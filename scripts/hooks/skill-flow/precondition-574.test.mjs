// #574 的測試：調研、原型與規格的派工，必須掛在地圖或規格底下。
// 縫隙有兩個：evaluateDispatchRoles（注入假的 fetchTicket）與 dispatch-gate 的 CLI（假的 gh 放進 PATH）。
// 測試不呼叫真實的 GitHub，紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkSpecIssue, isMapIssue, isSpecIssue, SPEC_SECTIONS } from './completion-checks.mjs';
import { evaluateDispatchRoles } from './dispatch-roles.mjs';
import { loadMap } from './lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'dispatch-gate.mjs');
const tmp = (name) => fs.mkdtempSync(path.join(os.tmpdir(), `skill-flow-574-${name}-`));
const readJsonl = (file) => fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l));
const REAL_MAP = loadMap();

/** 假的家目錄：替對照表每個 skill 放一份 SKILL.md。 */
function makeFiles() {
  const home = tmp('home');
  const root = tmp('root');
  const paths = {};
  for (const e of REAL_MAP.skills) {
    const file = e.skillMd.startsWith('~/') ? path.join(home, e.skillMd.slice(2).replace(/\*/g, 'x')) : path.join(root, e.skillMd.replace(/\*/g, 'x'));
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, `# ${e.name}\n`);
    paths[e.name] = file;
  }
  return { home, root, paths };
}
const { home, root, paths } = makeFiles();
process.env.SKILL_FLOW_ROOT = root;

const REPORT = '報告位置：/Users/x/notes/report.md';
const prompt = (skill, ticket) =>
  [`skill：${skill}`, `SKILL.md：${paths[skill]}`, ticket ? `票號：#${ticket}` : null, '完成條件：回報', ['research', 'deep-research'].includes(skill) ? REPORT : null].filter(Boolean).join('\n');
const event = (p, extra = {}) => ({ session_id: 's1', hook_event_name: 'PreToolUse', tool_name: 'Agent', tool_input: { description: '工作', prompt: p }, ...extra });

const specBody = SPEC_SECTIONS.map((s) => `## ${s}\n\n內容`).join('\n\n');
const T = {
  map: { number: 561, labels: ['wayfinder:map'], body: '', comments: [], parent: null },
  childOfMap: { number: 600, labels: ['wayfinder:research'], body: '', comments: [], parent: { number: 561, labels: ['wayfinder:map'], body: '' } },
  spec: { number: 298, labels: ['ready-for-agent'], body: specBody, comments: [], parent: null },
  childOfSpec: { number: 574, labels: ['ready-for-agent'], body: '## What to build', comments: [], parent: { number: 298, labels: ['ready-for-agent'], body: specBody } },
  plain: { number: 700, labels: ['ready-for-agent'], body: '## What to build', comments: [], parent: null },
  plainWithOtherParent: { number: 701, labels: ['bug'], body: '', comments: [], parent: { number: 50, labels: ['bug'], body: '' } },
  decided: { number: 702, labels: [], body: '', comments: ['進度更新', '【定案】用方案 A'], parent: null },
};
const evalWith = (p, ticket, map = REAL_MAP) => {
  const calls = [];
  const result = evaluateDispatchRoles(event(p), map, {
    home,
    logDir: tmp('log'),
    fetchTicket: (repo, n) => {
      calls.push([repo, n]);
      return typeof ticket === 'function' ? ticket() : ticket;
    },
  });
  return { result, calls };
};

test('地圖與規格的判斷與完成檢查表同一處：isMapIssue、isSpecIssue 與 checkSpecIssue 一致', () => {
  assert.equal(isMapIssue(T.map), true);
  assert.equal(isMapIssue(T.plain), false);
  assert.equal(isSpecIssue(T.spec), true);
  assert.equal(isSpecIssue(T.plain), false);
  assert.equal(isSpecIssue({ ...T.spec, labels: [] }), false, '缺 ready-for-agent 不是規格');
  assert.equal(isSpecIssue({ ...T.spec, body: '## Solution' }), false, '缺章節不是規格');
  for (const t of [T.spec, T.plain, { ...T.spec, labels: [] }]) assert.equal(isSpecIssue(t), checkSpecIssue(t).length === 0);
});

test('重放來源事件：沒有地圖、沒有票號，依序派 research、deep-research、prototype，三次都擋下，也不呼叫 GitHub', () => {
  for (const skill of ['research', 'deep-research', 'prototype']) {
    const { result, calls } = evalWith(prompt(skill, null), T.map);
    assert.equal(result.action, 'block', skill);
    assert.equal(result.reason, 'precondition-no-ticket', skill);
    assert.match(result.message, /新的範圍先用 `wayfinder` 立地圖，再把這項工作開成地圖的子票/, skill);
    assert.match(result.message, /`\[skip-flow\]`/);
    assert.equal(calls.length, 0, '沒有票號不查 GitHub');
  }
});

test('合規：票是地圖的子票時派 research 放行，並標出前置檢查通過', () => {
  const { result, calls } = evalWith(prompt('research', 600), T.childOfMap);
  assert.equal(result.action, 'allow');
  assert.deepEqual(result.precondition, { reason: 'precondition-ok', skill: 'research', action: 'allow' });
  assert.deepEqual(calls, [['champagne5722/rent-poc', 600]]);
});

test('放行的四種關係：票是地圖、上層票是地圖、票是規格、上層票是規格', () => {
  for (const [name, ticket] of [['票是地圖', T.map], ['上層票是地圖', T.childOfMap], ['票是規格', T.spec], ['上層票是規格', T.childOfSpec]]) {
    for (const skill of ['research', 'deep-research', 'prototype']) {
      const { result } = evalWith(prompt(skill, ticket.number), ticket);
      assert.equal(result.action, 'allow', `${name} ${skill}`);
      assert.equal(result.precondition.reason, 'precondition-ok');
    }
  }
});

test('票不是地圖也不是規格，上層票也不是：擋下，訊息列出查到的票與缺少的關係', () => {
  for (const ticket of [T.plain, T.plainWithOtherParent]) {
    const { result } = evalWith(prompt('prototype', ticket.number), ticket);
    assert.equal(result.action, 'block');
    assert.equal(result.reason, 'precondition-not-under-map-or-spec');
    assert.match(result.message, new RegExp(`票 #${ticket.number}`));
    assert.match(result.message, /查到：票 #\d+（.+），(沒有上層票|上層票 #\d+)/);
    assert.match(result.message, /缺少的關係：票是地圖或規格，或上層票是地圖或規格/);
    assert.match(result.message, /`wayfinder`/);
  }
  assert.match(evalWith(prompt('research', 701), T.plainWithOtherParent).result.message, /上層票 #50（bug）/);
});

test('to-spec：沒有票號擋下；票或上層票是地圖放行；有定案留言放行；其他擋下', () => {
  assert.equal(evalWith(prompt('to-spec', null), T.map).result.reason, 'precondition-no-ticket');
  assert.equal(evalWith(prompt('to-spec', 561), T.map).result.action, 'allow');
  assert.equal(evalWith(prompt('to-spec', 600), T.childOfMap).result.action, 'allow');
  assert.equal(evalWith(prompt('to-spec', 702), T.decided).result.action, 'allow');
  const blocked = evalWith(prompt('to-spec', 700), T.plain).result;
  assert.equal(blocked.action, 'block');
  assert.equal(blocked.reason, 'precondition-spec-not-decided');
  assert.match(blocked.message, /票 #700/);
  assert.match(blocked.message, /【定案】/);
  // 規格不算 to-spec 的前一步：規格本身沒有定案留言時仍擋下
  assert.equal(evalWith(prompt('to-spec', 298), T.spec).result.action, 'block');
});

test('查不到票（回傳空、丟出錯誤、沒有查詢函式）時放行，並標成 precondition-unknown', () => {
  for (const ticket of [null, () => { throw new Error('boom'); }]) {
    const { result } = evalWith(prompt('research', 600), ticket);
    assert.equal(result.action, 'allow');
    assert.deepEqual(result.precondition, { reason: 'precondition-unknown', skill: 'research', action: 'note' });
  }
  const noFetch = evaluateDispatchRoles(event(prompt('research', 600)), REAL_MAP, { home, logDir: tmp('log') });
  assert.equal(noFetch.action, 'allow');
  assert.equal(noFetch.precondition.reason, 'precondition-unknown');
});

test('其他派工不受影響：none、implement、tdd 不查 GitHub', () => {
  for (const p of ['skill：none，查單一檔案的行數', prompt('implement', 574), prompt('tdd', 574)]) {
    const { result, calls } = evalWith(p, T.plain);
    assert.equal(result.action, 'allow');
    assert.equal(result.precondition, undefined);
    assert.equal(calls.length, 0);
  }
});

test('enforce 是 false 時，違規只記錄（warn）', () => {
  const { result } = evalWith(prompt('research', null), T.map, { ...REAL_MAP, enforce: false });
  assert.equal(result.action, 'warn');
  assert.equal(result.reason, 'precondition-no-ticket');
});

test('票在地圖底下兩層（地圖的子票的子票）時放行', () => {
  const grandchild = { number: 30, labels: ['wayfinder:research'], body: '', comments: [], parent: { number: 20, labels: ['wayfinder:task'], body: '', parent: { number: 10, labels: ['wayfinder:map'], body: '' } } };
  assert.equal(evalWith(prompt('research', 30), grandchild).result.action, 'allow');
  assert.equal(evalWith(prompt('to-spec', 30), grandchild).result.action, 'allow');
});

test('擋下訊息不超過 1,500 字元', () => {
  for (const [skill, ticket, t] of [['research', null, T.map], ['prototype', 700, T.plain], ['to-spec', 700, T.plain]]) {
    assert.ok(evalWith(prompt(skill, ticket), t).result.message.length <= 1500);
  }
});

// ---- CLI 層：假的 gh 放進 PATH ----

const graphql = (ticket) => JSON.stringify({
  data: {
    repository: {
      issue: {
        number: ticket.number,
        body: ticket.body,
        labels: { nodes: ticket.labels.map((name) => ({ name })) },
        comments: { nodes: ticket.comments.map((body) => ({ body })) },
        parent: ticket.parent ? { number: ticket.parent.number, body: ticket.parent.body, labels: { nodes: ticket.parent.labels.map((name) => ({ name })) } } : null,
      },
    },
  },
});

function runGate(ev, ghBody, { logDir = tmp('log'), extraEnv = {}, mapFile = null } = {}) {
  const bin = tmp('fakegh');
  fs.writeFileSync(path.join(bin, 'gh'), `#!/bin/sh\n${ghBody}\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [GATE], {
    input: JSON.stringify(ev),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${bin}:${process.env.PATH}`, SKILL_FLOW_HOME: home, SKILL_FLOW_LOG_DIR: logDir, ...(mapFile ? { SKILL_FLOW_MAP: mapFile } : {}), ...extraEnv },
  });
  const file = path.join(logDir, `${ev.session_id}.decisions.jsonl`);
  return { ...r, records: fs.existsSync(file) ? readJsonl(file) : [], logDir };
}
const ghReturns = (ticket) => `cat <<'JSON'\n${graphql(ticket)}\nJSON`;

test('CLI 重放來源事件：三次都結束碼 2，gh 一次都沒被呼叫，紀錄含原因代碼', () => {
  const logDir = tmp('log');
  const marker = path.join(logDir, 'called');
  for (const skill of ['research', 'deep-research', 'prototype']) {
    const r = runGate(event(prompt(skill, null)), `touch ${marker}; exit 1`, { logDir });
    assert.equal(r.status, 2, skill);
    assert.match(r.stderr, /新的範圍先用 `wayfinder` 立地圖/);
    const rec = r.records.at(-1);
    assert.deepEqual([rec.type, rec.reason, rec.action], ['dispatch', 'precondition-no-ticket', 'block']);
    assert.ok(!JSON.stringify(r.records).includes('完成條件'), '紀錄不含提示全文');
  }
  assert.equal(fs.existsSync(marker), false);
});

test('CLI：票是地圖的子票，派 research 放行，留 precondition-ok 與 skill-ok 兩筆紀錄', () => {
  const r = runGate(event(prompt('research', 600)), ghReturns(T.childOfMap));
  assert.equal(r.status, 0);
  assert.equal(r.stderr, '');
  assert.deepEqual(r.records.map((x) => [x.reason, x.action]).sort(), [['precondition-ok', 'allow'], ['skill-ok', 'allow']]);
});

test('CLI：票沒有掛在地圖或規格底下，結束碼 2，訊息列出查到的票', () => {
  const r = runGate(event(prompt('prototype', 700)), ghReturns(T.plain));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /票 #700/);
  assert.equal(r.records.at(-1).reason, 'precondition-not-under-map-or-spec');
});

test('CLI：gh 出錯、輸出不是 JSON、逾時都放行並留 precondition-unknown，且不久等', () => {
  for (const body of ['echo boom >&2; exit 1', 'echo not-json', 'sleep 5']) {
    const t0 = Date.now();
    const r = runGate(event(prompt('research', 600)), body, { extraEnv: { SKILL_FLOW_PRECONDITION_TIMEOUT_MS: '300' } });
    assert.equal(r.status, 0, body);
    assert.ok(r.records.some((x) => x.reason === 'precondition-unknown' && x.action === 'note'), body);
    assert.ok(Date.now() - t0 < 4000, `${body} 不得久等`);
  }
});

test('CLI：使用者的 [skip-flow] 放行一次被擋下的派工，授權用掉後再擋', () => {
  const logDir = tmp('log');
  fs.writeFileSync(path.join(logDir, 's1.skip-flow.jsonl'), `${JSON.stringify({ type: 'skip-flow-grant', session_id: 's1', id: 'g1', ts: new Date().toISOString() })}\n`);
  const first = runGate(event(prompt('research', null)), 'exit 1', { logDir });
  assert.equal(first.status, 0);
  const uses = readJsonl(path.join(logDir, 's1.skip-flow.jsonl')).filter((x) => x.type === 'skip-flow-use');
  assert.equal(uses.length, 1);
  assert.equal(uses[0].gate, 'dispatch-gate');
  assert.equal(runGate(event(prompt('research', null)), 'exit 1', { logDir }).status, 2);
});

test('CLI：不含這幾個 skill 的派工不呼叫 gh', () => {
  const logDir = tmp('log');
  const marker = path.join(logDir, 'called');
  for (const p of [prompt('implement', 574), 'skill：none，查單一檔案的行數']) {
    const r = runGate(event(p), `touch ${marker}; exit 1`, { logDir });
    assert.equal(r.status, 0);
  }
  assert.equal(fs.existsSync(marker), false);
});

test('CLI：對照表壞掉或前置檢查出錯時放行', () => {
  const logDir = tmp('log');
  const badMap = path.join(logDir, 'bad.json');
  fs.writeFileSync(badMap, JSON.stringify({ enforce: true, skills: [null] }));
  assert.equal(runGate(event(prompt('research', null)), 'exit 1', { logDir, mapFile: badMap }).status, 0);
});

test('統計指令算得到前置檢查的判斷', () => {
  const logDir = tmp('log');
  runGate(event(prompt('research', null)), 'exit 1', { logDir });
  runGate(event(prompt('research', 600)), ghReturns(T.childOfMap), { logDir });
  runGate(event(prompt('research', 600)), 'exit 1', { logDir });
  const r = spawnSync(process.execPath, [path.join(here, 'gate-stats.mjs'), '--json'], { encoding: 'utf8', env: { ...process.env, SKILL_FLOW_LOG_DIR: logDir } });
  const s = JSON.parse(r.stdout);
  const row = (reason) => s.groups.find((g) => g.gate === 'dispatch' && g.reason === reason);
  assert.equal(row('precondition-no-ticket').block, 1);
  assert.equal(row('precondition-ok').allow, 1);
  assert.equal(row('precondition-unknown').note, 1);
});

test('說明文件與派工範本寫明前置檢查', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  const template = fs.readFileSync(path.join(here, 'dispatch-template.md'), 'utf8');
  assert.match(readme, /### 派工的前置檢查（#574）/);
  assert.match(readme, /precondition-no-ticket/);
  assert.match(template, /地圖或規格/);
  assert.match(template, /`wayfinder`/);
});
