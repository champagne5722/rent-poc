// 完成檢查表的測試。執行：node --test scripts/hooks/skill-flow/
// 縫有兩個：checkCompletion（產出物檢查）與 decide（事件進、擋或放行出），另加 CLI 的結束碼。
// 讀 issue 的函式一律用假的，不呼叫 GitHub。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { checkCompletion, extractIssueNumbers, SPEC_SECTIONS } from './completion-checks.mjs';
import { createFileStore, decide, MAX_BLOCKS, resolveContext } from './completion-gate.mjs';
import { assignmentLogPath, bindAssignment, findAssignment } from './dispatch-rules.mjs';
import { appendRecord } from './lib.mjs';

const CLI = fileURLToPath(new URL('./completion-gate.mjs', import.meta.url));

function issue(number, over = {}) {
  return { number, body: '', labels: [], parent: null, blockedBy: [], blocking: [], ...over };
}
const fullSpecBody = SPEC_SECTIONS.map((s) => `## ${s}\n\n內容`).join('\n\n');
function fakeFetch(issues) {
  return async (_repo, n) => issues.find((i) => i.number === n) ?? null;
}
function mapFile(enforce) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-map-')), 'skill-map.json');
  fs.writeFileSync(f, JSON.stringify({ enforce, skills: [] }));
  return f;
}
const ON = mapFile(true);
const OFF = mapFile(false);
function readJsonl(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l));
}
// 指派紀錄：完成檢查從這裡讀「工人被指派哪個 skill」，不讀環境變數（#330）。
function seedAssignment(dir, { agentId, skill, source = null, id = `as-${agentId}` }) {
  appendRecord(assignmentLogPath(dir), { type: 'assignment', session_id: 's1', assignment_id: id, skill, skills: [skill], source });
  appendRecord(assignmentLogPath(dir), { type: 'assignment-bound', assignment_id: id, agent_id: agentId, session_id: 's1' });
}
const WORKERS = ['a1', 'a2', 'b1', 'z'];
function tmpStore(skill = 'to-spec') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-test-'));
  for (const agentId of WORKERS) seedAssignment(dir, { agentId, skill });
  return createFileStore(dir);
}

test('to-spec：七個章節與標籤都在時通過', async () => {
  const r = await checkCompletion({
    skill: 'to-spec',
    report: '完成。產出物：#400',
    fetchIssue: fakeFetch([issue(400, { body: fullSpecBody, labels: ['ready-for-agent'] })]),
  });
  assert.deepEqual(r, { ok: true, missing: [] });
});

test('to-spec：缺章節與缺標籤時列出缺少的項目', async () => {
  const body = SPEC_SECTIONS.filter((s) => s !== 'Out of Scope').map((s) => `## ${s}`).join('\n');
  const r = await checkCompletion({
    skill: 'to-spec',
    report: '產出物：#400',
    fetchIssue: fakeFetch([issue(400, { body, labels: ['bug'] })]),
  });
  assert.equal(r.ok, false);
  assert.deepEqual(r.missing, ['#400 缺少章節「Out of Scope」', '#400 缺少標籤 ready-for-agent']);
});

test('to-tickets：都是來源的子 issue 且有阻擋關係時通過', async () => {
  const r = await checkCompletion({
    skill: 'to-tickets',
    report: '產出物：#11 #12',
    source: 10,
    fetchIssue: fakeFetch([
      issue(11, { parent: 10, blocking: [12] }),
      issue(12, { parent: 10, blockedBy: [11] }),
    ]),
  });
  assert.equal(r.ok, true);
});

test('to-tickets：不是子 issue 或沒有阻擋關係時列出缺少的項目', async () => {
  const r = await checkCompletion({
    skill: 'to-tickets',
    report: '產出物：#11 #12 #13',
    source: 10,
    fetchIssue: fakeFetch([
      issue(11, { parent: 10, blocking: [12] }),
      issue(12, { parent: 10, blockedBy: [11] }),
      issue(13, { parent: 99 }),
    ]),
  });
  assert.deepEqual(r.missing, [
    '#13 的父層是 #99，不是來源 issue #10',
    '#13 沒有原生阻擋關係（blocked-by 與 blocking 都是空的）',
  ]);
  const noParent = await checkCompletion({
    skill: 'to-tickets',
    report: '產出物：#11 #12',
    source: 10,
    fetchIssue: fakeFetch([issue(11, { blocking: [12] }), issue(12, { parent: 10, blockedBy: [11] })]),
  });
  assert.deepEqual(noParent.missing, ['#11 不是任何 issue 的子 issue']);
});

test('to-tickets：只有一張票時不要求阻擋關係', async () => {
  const r = await checkCompletion({
    skill: 'to-tickets',
    report: '產出物：#11',
    source: 10,
    fetchIssue: fakeFetch([issue(11, { parent: 10 })]),
  });
  assert.equal(r.ok, true);
});

test('報告沒有編號時視為缺少；讀不到 issue 時丟出 Error', async () => {
  const none = await checkCompletion({ skill: 'to-spec', report: '做完了', fetchIssue: fakeFetch([]) });
  assert.equal(none.ok, false);
  await assert.rejects(
    checkCompletion({ skill: 'to-spec', report: '產出物：#404', fetchIssue: fakeFetch([]) }),
    /讀不到 issue #404/,
  );
});

test('沒有檢查表的 skill 一律通過', async () => {
  const r = await checkCompletion({ skill: 'grilling', report: '', fetchIssue: fakeFetch([]) });
  assert.equal(r.ok, true);
});

test('extractIssueNumbers：有「產出物」行就只取那一行，並排除來源', () => {
  assert.deepEqual(extractIssueNumbers('參考 #1\n產出物：#5、#6\n另見 #7'), [5, 6]);
  assert.deepEqual(extractIssueNumbers('見 #10 與 https://github.com/o/r/issues/11', 10), [11]);
});

// decide 的測試
const missingSpec = fakeFetch([issue(400, { body: '## Solution', labels: [] })]);
const goodSpec = fakeFetch([issue(400, { body: fullSpecBody, labels: ['ready-for-agent'] })]);
const handback = (message, extra = {}) => ({
  hook_event_name: 'PreToolUse',
  tool_name: 'SubagentHandback',
  tool_input: { message },
  agent_id: 'a1',
  ...extra,
});

test('decide：enforce 為 true 且缺少項目時擋下並寫出缺少的項目', async () => {
  const r = await decide(handback('產出物：#400'), { store: tmpStore(), fetchIssue: missingSpec, mapPath: ON });
  assert.equal(r.block, true);
  assert.match(r.message, /缺少章節「Problem Statement」/);
  assert.match(r.message, /缺少標籤 ready-for-agent/);
});

test('decide：enforce 為 false 時只記錄，不擋下', async () => {
  const store = tmpStore();
  const r = await decide(handback('產出物：#400'), {
    store,
    fetchIssue: missingSpec,
   
    mapPath: OFF,
  });
  assert.equal(r.block, false);
  assert.equal(store.blocks('a1'), 0);
  const [rec] = readJsonl(path.join(store.dir, 'completion.jsonl'));
  assert.equal(rec.type, 'only-log');
  assert.equal(rec.agent_id, 'a1');
  assert.ok(rec.missing.includes('#400 缺少標籤 ready-for-agent'));
});

test('decide：讀不到 issue、gh 失敗、fetch 丟例外時放行並留 error 紀錄（enforce 為 true）', async () => {
  const failures = {
    讀不到: async () => null,
    gh失敗: async () => {
      throw new Error('gh: exit 1');
    },
    逾時: async () => {
      throw new Error('ETIMEDOUT');
    },
  };
  for (const [name, fetchIssue] of Object.entries(failures)) {
    const store = tmpStore();
    const r = await decide(handback('產出物：#400'), { store, fetchIssue, mapPath: ON });
    assert.equal(r.block, false, name);
    const [rec] = readJsonl(path.join(store.dir, 'errors.jsonl'));
    assert.equal(rec.type, 'error', name);
    assert.equal(rec.agent_id, 'a1', name);
    assert.equal(store.blocks('a1'), 0, name);
  }
});

test('decide：store 壞掉時也放行', async () => {
  const store = tmpStore();
  store.isPassed = () => {
    throw new Error('disk');
  };
  const r = await decide(
    { hook_event_name: 'SubagentStop', last_assistant_message: '產出物：#400', agent_id: 'z' },
    { store, fetchIssue: missingSpec, mapPath: ON },
  );
  assert.equal(r.block, false);
});

test('decide：enforce 沒設定時預設不擋下', async () => {
  const r = await decide(handback('產出物：#400'), {
    store: tmpStore(),
    fetchIssue: missingSpec,
    mapPath: path.join(os.tmpdir(), 'no-such-skill-map.json'),
  });
  assert.equal(r.block, false);
});

test('decide：通過時放行，enforce 為 true 與 false 都一樣', async () => {
  for (const mapPath of [ON, OFF]) {
    const r = await decide(handback('產出物：#400'), {
      store: tmpStore(),
      fetchIssue: goodSpec,
     
      mapPath,
    });
    assert.equal(r.block, false);
  }
});

test('decide：同一個工人最多擋 MAX_BLOCKS 次，之後放行', async () => {
  const store = tmpStore();
  const deps = { store, fetchIssue: missingSpec, mapPath: ON };
  for (let i = 0; i < MAX_BLOCKS; i += 1) {
    assert.equal((await decide(handback('產出物：#400'), deps)).block, true);
  }
  assert.equal((await decide(handback('產出物：#400'), deps)).block, false);
  const recs = readJsonl(path.join(store.dir, 'completion.jsonl'));
  assert.equal(recs.at(-1).type, 'release-after-limit');
  assert.deepEqual(recs.at(-1).event_keys, ['agent_id', 'hook_event_name', 'tool_input', 'tool_name']);
  assert.equal(recs.at(-1).agent_type, null);
  assert.ok(!JSON.stringify(recs.at(-1)).includes('產出物'));
});

test('decide：不同工人各自計數', async () => {
  const store = tmpStore();
  const deps = { store, fetchIssue: missingSpec, mapPath: ON };
  for (let i = 0; i < MAX_BLOCKS; i += 1) await decide(handback('產出物：#400'), deps);
  assert.equal((await decide(handback('產出物：#400', { agent_id: 'a2' }), deps)).block, true);
});

test('decide：SubagentStop 與 Stop 讀 last_assistant_message', async () => {
  for (const hook_event_name of ['SubagentStop', 'Stop']) {
    const r = await decide(
      { hook_event_name, last_assistant_message: '產出物：#400', agent_id: 'b1' },
      { store: tmpStore(), fetchIssue: missingSpec, mapPath: ON },
    );
    assert.equal(r.block, true, hook_event_name);
  }
});

test('decide：交接工具通過後，同一工人的 SubagentStop 放行', async () => {
  const store = tmpStore();
  const deps = { store, fetchIssue: goodSpec, mapPath: ON };
  assert.equal((await decide(handback('產出物：#400'), deps)).block, false);
  const stop = { hook_event_name: 'SubagentStop', last_assistant_message: '已回報', agent_id: 'a1' };
  assert.equal((await decide(stop, { ...deps, fetchIssue: missingSpec })).block, false);
});

test('decide：沒指派 skill、其他工具、其他事件都放行', async () => {
  const deps = { store: tmpStore(), fetchIssue: missingSpec, mapPath: ON };
  assert.equal((await decide(handback('產出物：#400', { agent_id: 'nobody' }), deps)).block, false);
  assert.equal((await decide({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }, deps)).block, false);
  assert.equal((await decide({ hook_event_name: 'SessionStart' }, deps)).block, false);
});

test('decide：查不到指派時放行並留一筆 no-assignment 紀錄（enforce 為 true 與 false）', async () => {
  for (const mapPath of [ON, OFF]) {
    const store = tmpStore();
    const r = await decide(handback('產出物：#400', { agent_id: 'nobody', agent_type: 'general-purpose' }), { store, fetchIssue: missingSpec, mapPath });
    assert.equal(r.block, false);
    const [rec] = readJsonl(path.join(store.dir, 'completion.jsonl'));
    assert.equal(rec.type, 'no-assignment');
    assert.equal(rec.agent_id, 'nobody');
    assert.equal(rec.agent_type, 'general-purpose');
    assert.ok(!JSON.stringify(rec).includes('產出物'));
  }
});

test('decide：沒有 agent_id 的事件（主控自己的 Stop）查不到指派時放行，不留紀錄', async () => {
  const store = tmpStore();
  const r = await decide({ hook_event_name: 'Stop', last_assistant_message: '產出物：#400', session_id: 's1' }, { store, fetchIssue: missingSpec, mapPath: ON });
  assert.equal(r.block, false);
  assert.ok(!fs.existsSync(path.join(store.dir, 'completion.jsonl')));
});

test('decide：指派的 skill 是 none 時放行，不記 no-assignment', async () => {
  const store = tmpStore('none');
  const r = await decide(handback('完成'), { store, fetchIssue: missingSpec, mapPath: ON });
  assert.equal(r.block, false);
  assert.ok(!fs.existsSync(path.join(store.dir, 'completion.jsonl')));
});

test('decide：來源票號取自指派紀錄，環境變數無效', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-test-'));
  seedAssignment(dir, { agentId: 'a1', skill: 'to-tickets', source: 10 });
  const fetchIssue = fakeFetch([issue(11, { parent: 99 })]);
  const saved = { ...process.env };
  process.env.SKILL_FLOW_SKILL = 'to-spec';
  process.env.SKILL_FLOW_SOURCE = '999';
  let r;
  try {
    r = await decide(handback('產出物：#11'), { store: createFileStore(dir), fetchIssue, mapPath: ON });
  } finally {
    for (const k of ['SKILL_FLOW_SKILL', 'SKILL_FLOW_SOURCE']) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
  assert.equal(r.block, true);
  assert.match(r.message, /#11 的父層是 #99，不是來源 issue #10/);
});

test('resolveContext：skill 與來源取自指派紀錄，enforce 只讀 skill-map.json，讀不到時是 false', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-ctx-'));
  seedAssignment(dir, { agentId: 'w', skill: 'to-tickets', source: 10 });
  const ev = { agent_id: 'w' };
  assert.deepEqual(resolveContext(ev, { mapPath: ON, logDir: dir }), {
    skill: 'to-tickets',
    skills: ['to-tickets'],
    source: 10,
    repo: 'champagne5722/rent-poc',
    enforce: true,
    assigned: true,
  });
  assert.deepEqual(resolveContext({ agent_id: 'other' }, { mapPath: ON, logDir: dir }), {
    skill: null,
    skills: [],
    source: null,
    repo: 'champagne5722/rent-poc',
    enforce: true,
    assigned: false,
  });
  assert.equal(resolveContext(ev, { mapPath: OFF, logDir: dir }).enforce, false);
  assert.equal(resolveContext(ev, { mapPath: path.join(os.tmpdir(), 'no-such.json'), logDir: dir }).enforce, false);
  const bad = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-bad-')), 'm.json');
  fs.writeFileSync(bad, '{壞掉');
  assert.equal(resolveContext(ev, { mapPath: bad, logDir: dir }).enforce, false);
});

// worktree 內的 hook 以 worktree 為根，主控的派工 hook 以主要工作目錄為根。兩邊的紀錄資料夾不同（#330 的真實紀錄發現）。
function makeWorktreePair() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-wt-'));
  const mainRoot = path.join(base, 'main');
  const wtRoot = path.join(mainRoot, '.claude', 'worktrees', 'agent-x');
  const gitdir = path.join(mainRoot, '.git', 'worktrees', 'agent-x');
  fs.mkdirSync(gitdir, { recursive: true });
  fs.mkdirSync(wtRoot, { recursive: true });
  fs.writeFileSync(path.join(wtRoot, '.git'), `gitdir: ${gitdir}\n`);
  const main = path.join(mainRoot, '.claude', 'skill-flow-loads');
  const wt = path.join(wtRoot, '.claude', 'skill-flow-loads');
  fs.mkdirSync(main, { recursive: true });
  fs.mkdirSync(wt, { recursive: true });
  return { main, wt };
}

test('完成檢查讀得到 worktree 的工人在主要工作目錄的指派（SubagentStart 與派工寫在不同資料夾）', async () => {
  const { main, wt } = makeWorktreePair();
  appendRecord(assignmentLogPath(main), { type: 'assignment', session_id: 's1', assignment_id: 'as1', skill: 'to-spec', skills: ['to-spec'], source: 5 });
  assert.equal(bindAssignment(wt, { agentId: 'w1', sessionId: 's1' }), 'as1');
  assert.equal(findAssignment(wt, { agentId: 'w1' }).skill, 'to-spec');
  assert.equal(findAssignment(wt, { agentId: 'w2' }), null);
  const r = await decide(handback('產出物：#400', { agent_id: 'w1' }), { store: createFileStore(wt), fetchIssue: missingSpec, mapPath: ON });
  assert.equal(r.block, true, '指派讀得到，缺項目就擋下');
});

// CLI。測試一律帶 SKILL_FLOW_LOG_DIR，不寫進 repo 的 .claude/skill-flow-loads（#330）。
function runCli(payload, dir, envOver = {}) {
  const base = { ...process.env };
  for (const k of Object.keys(base)) if (k.startsWith('SKILL_FLOW_')) delete base[k];
  return spawnSync('node', [CLI], {
    input: typeof payload === 'string' ? payload : JSON.stringify(payload),
    encoding: 'utf8',
    env: { ...base, SKILL_FLOW_LOG_DIR: dir, ...envOver },
  });
}
const cliDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-cli-'));

test('CLI：輸入壞掉或沒指派 skill 時結束碼 0', () => {
  const dir = cliDir();
  assert.equal(runCli('not json', dir).status, 0);
  assert.equal(runCli(handback('產出物：#400'), dir).status, 0);
  const [rec] = readJsonl(path.join(dir, 'completion.jsonl'));
  assert.equal(rec.type, 'no-assignment');
});

test('CLI：gh 不在 PATH 時結束碼 0 並留 error 紀錄，stderr 無輸出', () => {
  const dir = cliDir();
  seedAssignment(dir, { agentId: 'a1', skill: 'to-spec' });
  const r = runCli(handback('產出物：#400'), dir, {
    PATH: path.dirname(process.execPath), // 只有 node，沒有 gh
  });
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.equal(readJsonl(path.join(dir, 'errors.jsonl'))[0].agent_id, 'a1');
});

test('CLI：沒有檢查表的 skill 結束碼 0，不呼叫 gh', () => {
  const dir = cliDir();
  seedAssignment(dir, { agentId: 'a1', skill: 'grilling' });
  const r = runCli(handback('完成'), dir);
  assert.equal(r.status, 0);
});
