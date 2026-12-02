// #312 的測試：[skip-flow] 的偵測、只放行一次、統計，以及接上各閘門。
// 所有紀錄都寫進暫存資料夾，不碰 .claude/skill-flow-loads/。用固定事件樣本，不啟動 Claude Code。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { activeGrant, consumeSkipFlow, handlePrompt, hasMarker, isUserPromptEvent, isRelayedMessage, skipFlowLogPath } from './skip-flow.mjs';
import { statsFromGit, statsFromLogs } from './skip-flow-stats.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const HOOK = path.join(here, 'skip-flow.mjs');
const DISPATCH = path.join(here, 'dispatch-gate.mjs');
const PROTECTED = path.join(here, 'protected-gate.mjs');
const CHECKPOINT = path.join(here, 'checkpoint-gate.mjs');
const ARTIFACT = path.join(here, 'artifact-gate.mjs');
const STATS = path.join(here, 'skip-flow-stats.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));

const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-${name}-`));
const readJsonl = (f) => fs.readFileSync(f, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8' });
const prompt = (text, extra = {}) => ({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: text, ...extra });
const run = (script, event, env) =>
  spawnSync('node', [script], { input: typeof event === 'string' ? event : JSON.stringify(event), encoding: 'utf8', env: { ...process.env, ...env } });

/** 建暫存紀錄資料夾與對照表（enforce 由參數決定）。 */
function setup(enforce) {
  const logDir = tmp('log');
  const home = tmp('home');
  const mapFile = path.join(logDir, 'map.json');
  const map = {
    enforce,
    skills: [
      { name: 'to-tickets', scenario: '拆票', artifact: '子 issue', triggers: ['拆票'], skillMd: '~/.claude/plugins/cache/*/mattpocock-skills/*/skills/*/to-tickets/SKILL.md' },
    ],
    protectedFiles: REAL_MAP.protectedFiles,
  };
  fs.writeFileSync(mapFile, JSON.stringify(map));
  return { logDir, home, env: { SKILL_FLOW_MAP: mapFile, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_HOME: home } };
}

// ---- 偵測：只有使用者親自送出的提示算數 ----

test('含標記的提示：寫授權；不含標記：不寫', () => {
  const { logDir } = setup(true);
  assert.equal(handlePrompt(logDir, prompt('照常做')), 'none');
  assert.equal(activeGrant(logDir, 's1'), null);
  assert.equal(handlePrompt(logDir, prompt('先跳過檢查 [skip-flow]')), 'granted');
  assert.ok(activeGrant(logDir, 's1'));
});

test('標記判斷：不分大小寫；反引號包住的程式碼不算', () => {
  assert.ok(hasMarker('[skip-flow] 直接改'));
  assert.ok(hasMarker('直接改 [SKIP-FLOW]'));
  assert.ok(!hasMarker('`[skip-flow]` 這個標記是做什麼的？'));
  assert.ok(!hasMarker('範例：\n```\n[skip-flow]\n```'));
  assert.ok(!hasMarker('skip-flow'));
  assert.ok(!hasMarker(null));
});

test('不是使用者親自送出的事件含標記，不產生授權', () => {
  const { logDir } = setup(true);
  const M = '[skip-flow]';
  const events = [
    { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: `做這件事 ${M}` } },
    { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo "${M}"` } },
    { session_id: 's1', hook_event_name: 'PostToolUse', tool_name: 'Read', tool_input: { file_path: '/a' }, tool_response: { content: M } },
    { session_id: 's1', hook_event_name: 'SubagentStop', last_assistant_message: `完成 ${M}` },
    { session_id: 's1', hook_event_name: 'Stop', last_assistant_message: M },
    // 即使 prompt 欄位含標記，事件類型不是 UserPromptSubmit 也不算
    { session_id: 's1', hook_event_name: 'PreToolUse', prompt: M },
    // 子代理內的事件（有 agent_id）不算
    prompt(M, { agent_id: 'w1' }),
    { session_id: 's1', prompt: M },
  ];
  for (const e of events) {
    assert.equal(isUserPromptEvent(e), false, JSON.stringify(e));
    assert.equal(handlePrompt(logDir, e), 'none');
  }
  assert.equal(fs.existsSync(skipFlowLogPath(logDir, 's1')), false);
});

test('hook 腳本：使用者提示含標記時寫授權，不記提示全文；其他事件不寫', () => {
  const { logDir, env } = setup(true);
  const secret = '密碼是 hunter2 請直接改 [skip-flow]';
  const r = run(HOOK, prompt(secret), env);
  assert.equal(r.status, 0);
  assert.match(JSON.parse(r.stdout).hookSpecificOutput.additionalContext, /skip-flow/);
  const text = fs.readFileSync(skipFlowLogPath(logDir, 's1'), 'utf8');
  assert.ok(!text.includes('hunter2'), '紀錄不得含提示全文');
  const [rec] = readJsonl(skipFlowLogPath(logDir, 's1'));
  assert.equal(rec.type, 'skip-flow-grant');
  assert.equal(rec.agent_id, null);
  assert.ok(rec.event_keys.includes('prompt'));
  // 模型寫的派工提示
  const other = run(HOOK, { session_id: 's2', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: '[skip-flow]' } }, env);
  assert.equal(other.status, 0);
  assert.equal(other.stdout, '');
  assert.equal(fs.existsSync(skipFlowLogPath(logDir, 's2')), false);
});

test('hook 自身出錯、讀不到資料時結束碼 0，並在 errors.jsonl 留一筆紀錄', () => {
  const { logDir, env } = setup(true);
  const bad = run(HOOK, '不是 JSON', env);
  assert.equal(bad.status, 0);
  assert.equal(bad.stdout, '');
  const [err] = readJsonl(path.join(logDir, 'errors.jsonl'));
  assert.equal(err.type, 'error');
  assert.equal(err.hook, 'skip-flow');
  // 紀錄資料夾位置被檔案擋住，寫不進去：仍然放行
  const blocker = path.join(tmp('blocker'), 'file');
  fs.writeFileSync(blocker, 'x');
  const r = run(HOOK, prompt('[skip-flow]'), { ...env, SKILL_FLOW_LOG_DIR: path.join(blocker, 'sub') });
  assert.equal(r.status, 0);
});

// ---- #447：轉送的訊息（子代理回報、其他對話的訊息、背景工作通知）不產生授權 ----
// 真實事件的欄位與使用者親自輸入時相同（見 README），所以用包裝標記判斷。測試資料是合成的，不含真實回報全文。

const REAL_KEYS = { cwd: '/x', permission_mode: 'default', prompt_id: 'p1', scratchpad_dir: '/t', session_title: 't', transcript_path: '/t.jsonl' };
const relayed = {
  agent: '<agent-message from="worker">\n完成。緊急出口是 [skip-flow] 的說明已更新。\n</agent-message>',
  cross: 'Another Claude session sent a message:\n<cross-session-message from="a">結果 [skip-flow]</cross-session-message>',
  task: '[SYSTEM NOTIFICATION - NOT USER INPUT]\n<task-notification><summary>done [skip-flow]</summary></task-notification>',
  reminder: '<system-reminder>背景工作結束 [skip-flow]</system-reminder>',
};

test('重放真實案例：子代理回報含標記，欄位與使用者輸入相同，仍不寫授權，留一筆已忽略', () => {
  const { logDir } = setup(true);
  for (const [name, text] of Object.entries(relayed)) {
    const e = prompt(text, REAL_KEYS);
    assert.equal(isUserPromptEvent(e), true, '欄位分辨不出來');
    assert.equal(isRelayedMessage(e.prompt), true, name);
    assert.equal(handlePrompt(logDir, e), 'ignored', name);
    assert.equal(activeGrant(logDir, 's1'), null, name);
  }
  const recs = readJsonl(skipFlowLogPath(logDir, 's1'));
  assert.equal(recs.length, 4);
  assert.ok(recs.every((r) => r.type === 'skip-flow-ignored' && r.reason === 'relayed-message'));
  assert.ok(!JSON.stringify(recs).includes('緊急出口'), '紀錄不得含提示內容');
});

test('包裝標記不在開頭（前面有別的文字）也判為轉送', () => {
  const { logDir } = setup(true);
  assert.equal(handlePrompt(logDir, prompt(`前言\n${relayed.agent}`, REAL_KEYS)), 'ignored');
  assert.equal(activeGrant(logDir, 's1'), null);
});

test('使用者親自輸入、含標記的提示仍然寫授權', () => {
  const { logDir } = setup(true);
  assert.equal(handlePrompt(logDir, prompt('這次放行 [skip-flow]', REAL_KEYS)), 'granted');
  assert.ok(activeGrant(logDir, 's1'));
  // 使用者討論這些包裝名稱（反引號包住）時，仍是使用者的提示
  const { logDir: l2 } = setup(true);
  assert.equal(handlePrompt(l2, prompt('`<task-notification>` 不算，但我放行 [skip-flow]', REAL_KEYS)), 'granted');
});

test('轉送的訊息送達時，使用者先前還沒用掉的授權不失效', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]', REAL_KEYS));
  const g = activeGrant(logDir, 's1');
  for (const text of [...Object.values(relayed), relayed.task.replace('[skip-flow]', '沒有標記')]) {
    handlePrompt(logDir, prompt(text, REAL_KEYS));
    assert.equal(activeGrant(logDir, 's1')?.id, g.id);
  }
  assert.equal(consumeSkipFlow(logDir, { session_id: 's1' }, 'g'), true);
});

test('hook 腳本：轉送的訊息含標記時不輸出授權提示，寫已忽略紀錄', () => {
  const { logDir, env } = setup(true);
  const r = run(HOOK, prompt(relayed.agent, REAL_KEYS), env);
  assert.equal(r.status, 0);
  assert.equal(r.stdout, '');
  assert.equal(readJsonl(skipFlowLogPath(logDir, 's1'))[0].type, 'skip-flow-ignored');
});

// ---- 只放行一次 ----

test('授權只能消耗一次，消耗後的下一次操作照常檢查', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]'));
  const e = { session_id: 's1', tool_name: 'Bash' };
  assert.equal(consumeSkipFlow(logDir, e, 'g1'), true);
  assert.equal(consumeSkipFlow(logDir, e, 'g1'), false);
  assert.equal(activeGrant(logDir, 's1'), null);
});

test('沒有授權時不放行；其他對話的授權不通用', () => {
  const { logDir } = setup(true);
  assert.equal(consumeSkipFlow(logDir, { session_id: 's1' }, 'g'), false);
  handlePrompt(logDir, prompt('[skip-flow]', { session_id: 'other' }));
  assert.equal(consumeSkipFlow(logDir, { session_id: 's1' }, 'g'), false);
});

test('使用者送出下一則不含標記的提示後，沒用掉的授權失效', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]'));
  assert.equal(handlePrompt(logDir, prompt('繼續')), 'reset');
  assert.equal(consumeSkipFlow(logDir, { session_id: 's1' }, 'g'), false);
});

test('子代理的操作（有 agent_id）不消耗授權', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]'));
  assert.equal(consumeSkipFlow(logDir, { session_id: 's1', agent_id: 'w1' }, 'g'), false);
  assert.ok(activeGrant(logDir, 's1'));
});

// ---- 接上閘門，enforce 的兩種值 ----

const dispatchEvent = (text = '幫我拆票', extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { prompt: text }, ...extra });

for (const enforce of [true, false]) {
  const label = `enforce=${enforce}`;

  test(`${label}：派工閘門，含標記放行當次，下一次照常檢查`, () => {
    const { logDir, env } = setup(enforce);
    assert.equal(run(DISPATCH, dispatchEvent(), env).status, enforce ? 2 : 0, '沒有標記：照常檢查');
    run(HOOK, prompt('這次先跳過 [skip-flow]'), env);
    assert.equal(run(DISPATCH, dispatchEvent(), env).status, 0, '含標記：放行當次');
    assert.equal(run(DISPATCH, dispatchEvent(), env).status, enforce ? 2 : 0, '下一次：照常檢查');
    const uses = readJsonl(skipFlowLogPath(logDir, 's1')).filter((r) => r.type === 'skip-flow-use');
    assert.equal(uses.length, 1);
    assert.equal(uses[0].gate, 'dispatch-gate');
  });

  test(`${label}：模型自己在派工提示寫 [skip-flow]，不放行`, () => {
    const { env } = setup(enforce);
    assert.equal(run(DISPATCH, dispatchEvent('幫我拆票 [skip-flow]'), env).status, enforce ? 2 : 0);
    assert.equal(run(DISPATCH, dispatchEvent('幫我拆票 [skip-flow]'), env).status, enforce ? 2 : 0);
  });

  test(`${label}：子代理的派工不消耗授權`, () => {
    const { env } = setup(enforce);
    run(HOOK, prompt('[skip-flow]'), env);
    assert.equal(run(DISPATCH, dispatchEvent('幫我拆票', { agent_id: 'w1' }), env).status, enforce ? 2 : 0);
    assert.equal(run(DISPATCH, dispatchEvent(), env).status, 0, '主控的派工仍可用授權');
  });

  test(`${label}：產出物閘門，含標記放行當次建 issue，下一次照常檢查`, () => {
    const { env } = setup(enforce);
    const issue = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue create -R a/b --title t --body b' } };
    assert.equal(run(ARTIFACT, issue, env).status, enforce ? 2 : 0);
    run(HOOK, prompt('[skip-flow]'), env);
    assert.equal(run(ARTIFACT, issue, env).status, 0);
    assert.equal(run(ARTIFACT, issue, env).status, enforce ? 2 : 0);
  });

  test(`${label}：檢查點閘門，含標記放行當次關票，下一次照常檢查`, () => {
    const { logDir, env } = setup(enforce);
    fs.writeFileSync(env.SKILL_FLOW_MAP, JSON.stringify({ ...REAL_MAP, enforce }));
    const close = { session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 1 -R a/b' } };
    assert.equal(run(CHECKPOINT, close, env).status, enforce ? 2 : 0, '沒有標記：照常檢查');
    run(HOOK, prompt('[skip-flow]'), env);
    assert.equal(run(CHECKPOINT, close, env).status, 0, '含標記：放行當次');
    assert.equal(run(CHECKPOINT, close, env).status, enforce ? 2 : 0, '下一次：照常檢查');
    const uses = readJsonl(skipFlowLogPath(logDir, 's1')).filter((r) => r.type === 'skip-flow-use');
    assert.equal(uses.length, 1);
    assert.equal(uses[0].gate, 'checkpoint-gate');
  });

  test(`${label}：commit 閘門，含標記放行當次並在 commit 寫 skip-flow 放行紀錄`, () => {
    const { logDir, env } = setup(enforce);
    const repo = tmp('repo');
    git(repo, 'init', '-q');
    git(repo, 'config', 'user.email', 't@example.com');
    git(repo, 'config', 'user.name', 't');
    fs.writeFileSync(path.join(repo, 'README.md'), 'init');
    git(repo, 'add', '.');
    git(repo, 'commit', '-q', '-m', 'init');
    const commit = (n) => {
      fs.writeFileSync(path.join(repo, 'GLOSSARY.md'), `v${n}`);
      git(repo, 'add', '.');
      const r = run(PROTECTED, { session_id: 's1', hook_event_name: 'PreToolUse', cwd: repo, tool_name: 'Bash', tool_input: { command: 'git commit -q -m x' } }, env);
      assert.equal(r.status, 0);
      return JSON.parse(r.stdout).hookSpecificOutput;
    };
    const first = commit(1);
    assert.equal(first.permissionDecision, enforce ? 'deny' : undefined, '沒有標記：照常檢查');
    run(HOOK, prompt('[skip-flow]'), env);
    const passed = commit(2);
    assert.equal(passed.permissionDecision, undefined);
    assert.equal(passed.additionalContext, undefined);
    execFileSync('sh', ['-c', passed.updatedInput.command], { cwd: repo });
    const trailers = git(repo, 'log', '-1', '--format=%(trailers:only,unfold)').trim().split('\n');
    assert.deepEqual(trailers, ['Skill-Flow-Record: v1', 'Skill-Flow-Pass: skip-flow GLOSSARY.md']);
    const next = commit(3);
    assert.equal(next.permissionDecision, enforce ? 'deny' : undefined, '下一次：照常檢查');
    if (!enforce) assert.match(next.updatedInput.command, /Skill-Flow-Pass: enforce-off GLOSSARY\.md/);
    assert.equal(readJsonl(skipFlowLogPath(logDir, 's1')).filter((r) => r.type === 'skip-flow-use').length, 1);
  });
}

// ---- 統計 ----

test('統計：依紀錄列出授權、放行與未使用次數，按閘門與日期分組', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]'));
  consumeSkipFlow(logDir, { session_id: 's1' }, 'dispatch-gate');
  handlePrompt(logDir, prompt('[skip-flow] 再一次'));
  consumeSkipFlow(logDir, { session_id: 's1' }, 'protected-gate');
  handlePrompt(logDir, prompt('[skip-flow] 沒用到', { session_id: 's2' }));
  const s = statsFromLogs(logDir);
  assert.equal(s.grants, 3);
  assert.equal(s.used, 2);
  assert.equal(s.unused, 1);
  assert.equal(s.sessions, 2);
  assert.deepEqual(s.byGate, { 'dispatch-gate': 1, 'protected-gate': 1 });
  assert.equal(Object.values(s.byDay).reduce((a, b) => a + b, 0), 3);
  assert.equal(statsFromLogs(logDir, { since: '2999-01-01' }).grants, 0);
  assert.deepEqual(statsFromLogs(path.join(logDir, '不存在')), { grants: 0, used: 0, unused: 0, byGate: {}, byDay: {}, sessions: 0 });
});

test('統計指令：輸出文字與 JSON；--git 數 commit 上的 skip-flow 放行行', () => {
  const { logDir } = setup(true);
  handlePrompt(logDir, prompt('[skip-flow]'));
  consumeSkipFlow(logDir, { session_id: 's1' }, 'dispatch-gate');
  const text = spawnSync('node', [STATS, '--dir', logDir], { encoding: 'utf8' });
  assert.equal(text.status, 0);
  assert.match(text.stdout, /授權 1 次，實際放行 1 次，未使用 0 次/);
  assert.match(text.stdout, /dispatch-gate：1 次/);
  const json = JSON.parse(spawnSync('node', [STATS, '--dir', logDir, '--json'], { encoding: 'utf8' }).stdout);
  assert.equal(json.logs.used, 1);

  const repo = tmp('repo');
  git(repo, 'init', '-q');
  git(repo, 'config', 'user.email', 't@example.com');
  git(repo, 'config', 'user.name', 't');
  fs.writeFileSync(path.join(repo, 'a'), '1');
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'one', '--trailer', 'Skill-Flow-Record: v1', '--trailer', 'Skill-Flow-Pass: skip-flow GLOSSARY.md', '--trailer', 'Skill-Flow-Pass: enforce-off docs/adr/x.md');
  fs.writeFileSync(path.join(repo, 'a'), '2');
  git(repo, 'commit', '-q', '-am', 'two', '--trailer', 'Skill-Flow-Pass: skip-flow DESIGN.md');
  assert.deepEqual(statsFromGit('HEAD', { cwd: repo }), { commits: 2, files: ['DESIGN.md', 'GLOSSARY.md'] });
});

test('settings.json 有 UserPromptSubmit 項目指向 skip-flow.mjs，既有項目不變', () => {
  const settings = JSON.parse(fs.readFileSync(path.resolve(here, '../../../.claude/settings.json'), 'utf8'));
  const entry = settings.hooks.UserPromptSubmit?.[0]?.hooks?.[0];
  assert.match(entry.command, /skip-flow\.mjs/);
  assert.match(entry.command, /\[ -f .* \] \|\| exit 0/);
  for (const k of ['SessionStart', 'PreToolUse', 'Stop', 'SubagentStop', 'PostToolUse', 'SubagentStart']) assert.ok(settings.hooks[k], k);
});
