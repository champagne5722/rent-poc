// #665 的測試：定案留言查做了什麼（S1-03、S1-04、S1-05）。
// 接縫：runFinalCommentChecks（檢查的入口，GitHub 查詢用假的）與 checkpoint-gate.mjs（hook 入口）。
// 紀錄一律寫進暫存資料夾（SKILL_FLOW_LOG_DIR），不連線，不寫進 repo 的 .claude/skill-flow-loads/。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { decisionLogPath, appendRecord, baseRecord, loadLogPath } from './lib.mjs';
import { trialRun } from './trial-run.mjs';
import { createFinalCommentChecks, docSection, finalCommentOps, issueNumberOf, runFinalCommentChecks } from './final-comment-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const GATE = path.join(here, 'checkpoint-gate.mjs');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const repoLoads = path.join(here, '..', '..', '..', '.claude', 'skill-flow-loads');
const IDS = ['S1-03', 'S1-04', 'S1-05'];

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-665-'));
const mapWith = (status) => ({ ...REAL_MAP, enforce: true, checks: Object.fromEntries(IDS.map((id) => [id, { status }])) });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const FULL = '【定案】\n\n## 決定\n用 A 方案。\n\n## 依據\nMatt 的 grilling。\n\n## 文件\n不需要改術語表與決策紀錄，因為沒有新詞，也沒有改產品行為。\n';
const NO_DOC = '【定案】\n\n## 決定\n用 A 方案。\n\n## 依據\nMatt 的 grilling。\n';
const commentEvent = (body, issue = 665, extra = {}) => ({
  session_id: 's1',
  hook_event_name: 'PreToolUse',
  tool_name: 'Bash',
  tool_input: { command: `gh issue comment ${issue} -R champagne5722/rent-poc --body-file - <<'EOF'\n${body}\nEOF` },
  ...extra,
});

/** 往對話的紀錄檔依序寫載入與活動。 */
function seed(logDir, steps, sessionId = 's1') {
  for (const [kind, name] of steps) {
    const rec = kind === 'load' ? { ...baseRecord('load', { session_id: sessionId }), skill: name, via: 'skill-tool', path: null } : { ...baseRecord('activity', { session_id: sessionId }), kind: name };
    appendRecord(loadLogPath(logDir, sessionId), rec);
  }
}
const env = (logDir) => ({ ...process.env, SKILL_FLOW_LOG_DIR: logDir });
const fakeLookup = (table) => (n) => table[n] ?? null;
const issueOf = (number, labels = [], parent = null) => ({ number, labels, body: '', comments: [], parent });
const byId = (results, id) => results.find((r) => r.check === id);

test('對照表登記三道檢查，試跑後狀態是 block；不屬於產品的地圖清單第一版只有 #599', () => {
  for (const id of IDS) assert.equal(REAL_MAP.checks[id]?.status, 'block', id);
  assert.deepEqual(REAL_MAP.nonProductMaps.map((m) => m.number), [599]);
});

// ---- S1-03 ----

test('S1-03 取自 2026-12-05：主控載入 grilling 後 6 秒重送定案留言，中間沒有使用者的訊息，被擋下', async () => {
  const logDir = tmp();
  seed(logDir, [['activity', 'user-reply'], ['load', 'grilling']]);
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  const s = byId(r, 'S1-03');
  assert.equal(s.action, 'block');
  assert.equal(s.reason, 'no-user-reply');
  assert.match(s.message, /使用者/);
  assert.match(s.message, /整個指令沒有執行/);
  assert.match(s.message, /寫檔/);
});

test('S1-03：載入之後使用者親自送出提示，放行', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-03').action, 'allow');
});

test('S1-03：使用者對提問工具的回答也算回覆', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grill-with-docs'], ['activity', 'user-answer']]);
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-03').action, 'allow');
});

test('S1-03：只算載入之後的回覆，載入之前的不算', async () => {
  const logDir = tmp();
  seed(logDir, [['activity', 'user-reply'], ['activity', 'user-answer'], ['load', 'grilling']]);
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-03').reason, 'no-user-reply');
});

test('S1-03：沒有載入 grilling 或 grill-with-docs 時不適用', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'wayfinder']]);
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-03').action, 'allow');
  assert.equal(byId(r, 'S1-03').reason, 'not-loaded');
});

// ---- S1-04 ----

test('S1-04（假操作：沒改文件也沒寫理由）：被擋下，訊息寫出兩種補法', async () => {
  const logDir = tmp();
  const r = await runFinalCommentChecks(commentEvent(NO_DOC), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  const s = byId(r, 'S1-04');
  assert.equal(s.action, 'block');
  assert.equal(s.reason, 'no-doc-change-or-reason');
  assert.match(s.message, /GLOSSARY\.md/);
  assert.match(s.message, /文件/);
  assert.match(s.message, /理由/);
});

test('S1-04：這個對話改過術語表或決策紀錄，放行', async () => {
  const logDir = tmp();
  seed(logDir, [['activity', 'doc-edit']]);
  const r = await runFinalCommentChecks(commentEvent(NO_DOC), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-04').action, 'allow');
  assert.equal(byId(r, 'S1-04').reason, 'doc-edited');
});

test('S1-04：留言有「文件」段，寫出不需要改與理由，放行', async () => {
  const logDir = tmp();
  const r = await runFinalCommentChecks(commentEvent(FULL), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-04').action, 'allow');
  assert.equal(byId(r, 'S1-04').reason, 'doc-reason-given');
});

test('S1-04：「文件」段只寫不改、沒寫理由，被擋下', async () => {
  const logDir = tmp();
  const r = await runFinalCommentChecks(commentEvent('【定案】\n\n## 文件\n不需要改。\n'), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.equal(byId(r, 'S1-04').action, 'block');
});

test('文件段的解析：標題、粗體標籤與同行寫法都認，其他段的字不算', () => {
  assert.match(docSection('## 文件\n不需要改，因為 X。\n## 其他\n別的') ?? '', /不需要改/);
  assert.match(docSection('**文件**：不改，理由是 X。') ?? '', /不改/);
  assert.match(docSection('文件：不需要改，因為 X。') ?? '', /不需要改/);
  assert.equal(docSection('## 決定\n文件很多，不需要改，因為 X。'), null);
  assert.ok(!(docSection('## 文件\n略\n## 依據\n不需要改，因為 X。') ?? '').includes('依據'));
});

// ---- S1-05 ----

const PRODUCT_TICKET = issueOf(701, [], issueOf(650, ['wayfinder:map']));

test('S1-05（假操作：產品地圖底下的票，只載入 grilling）：被擋下，訊息寫出要載入 grill-with-docs', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const r = await runFinalCommentChecks(commentEvent(FULL, 701), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({ 701: PRODUCT_TICKET }) });
  const s = byId(r, 'S1-05');
  assert.equal(s.action, 'block');
  assert.equal(s.reason, 'no-grill-with-docs');
  assert.match(s.message, /grill-with-docs/);
  assert.match(s.message, /grilling/);
  assert.match(s.message, /650/);
});

test('S1-05：票本身是產品地圖也算', async () => {
  const logDir = tmp();
  const r = await runFinalCommentChecks(commentEvent(FULL, 650), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({ 650: issueOf(650, ['wayfinder:map']) }) });
  assert.equal(byId(r, 'S1-05').reason, 'no-grill-with-docs');
});

test('S1-05：載入過 grill-with-docs，放行，而且不查 GitHub', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grill-with-docs'], ['activity', 'user-reply']]);
  let calls = 0;
  const lookupIssue = (n) => {
    calls += 1;
    return fakeLookup({ 701: PRODUCT_TICKET })(n);
  };
  const r = await runFinalCommentChecks(commentEvent(FULL, 701), mapWith('block'), { env: env(logDir), lookupIssue });
  assert.equal(byId(r, 'S1-05').action, 'allow');
  assert.equal(calls, 0);
});

test('S1-05：地圖在不屬於產品的地圖清單（#599），只載入 grilling 也放行', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const table = { 658: issueOf(658, [], issueOf(599, ['wayfinder:map'])), 599: issueOf(599, ['wayfinder:map']) };
  for (const n of [658, 599]) {
    const r = await runFinalCommentChecks(commentEvent(FULL, n), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup(table) });
    assert.equal(byId(r, 'S1-05').action, 'allow', String(n));
    assert.equal(byId(r, 'S1-05').reason, 'non-product-map');
  }
});

test('S1-05：票與上層票都不是地圖，放行', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const r = await runFinalCommentChecks(commentEvent(FULL, 5), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({ 5: issueOf(5, ['bug'], issueOf(4, ['ready-for-agent'])) }) });
  assert.equal(byId(r, 'S1-05').action, 'allow');
  assert.equal(byId(r, 'S1-05').reason, 'not-product-map');
});

test('S1-05：查不到 GitHub 時放行並留紀錄（github-unavailable）', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const r = await runFinalCommentChecks(commentEvent(FULL, 701), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  const s = byId(r, 'S1-05');
  assert.equal(s.action, 'note');
  assert.equal(s.reason, 'github-unavailable');
  const recs = readJsonl(decisionLogPath(logDir, 's1')).filter((x) => x.check === 'S1-05');
  assert.equal(recs.at(-1).reason, 'github-unavailable');
});

// ---- 照規則做而放行 ----

test('照規則做：載入 grill-with-docs、使用者回覆、改過 ADR，三條都放行', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grill-with-docs'], ['activity', 'user-reply'], ['activity', 'doc-edit']]);
  const r = await runFinalCommentChecks(commentEvent(NO_DOC, 701), mapWith('block'), { env: env(logDir), lookupIssue: fakeLookup({ 701: PRODUCT_TICKET }) });
  assert.deepEqual(r.map((x) => x.action), ['allow', 'allow', 'allow']);
});

// ---- 狀態與紀錄 ----

test('狀態是只記錄：同樣的違規放行並留一筆 warn 紀錄，紀錄不含留言內容', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling']]);
  const body = `${NO_DOC}\n祕密留言內容 XYZ`;
  const r = await runFinalCommentChecks(commentEvent(body), mapWith('log-only'), { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.deepEqual([byId(r, 'S1-03').action, byId(r, 'S1-04').action], ['warn', 'warn']);
  const recs = readJsonl(decisionLogPath(logDir, 's1'));
  assert.deepEqual(recs.map((x) => x.check).sort(), IDS);
  assert.ok(!JSON.stringify(recs).includes('XYZ'));
});

test('三條各自有狀態：只有一條登記成 block 時，另兩條仍只記錄', async () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling']]);
  const map = { ...mapWith('log-only'), checks: { 'S1-03': { status: 'block' }, 'S1-04': { status: 'log-only' }, 'S1-05': { status: 'log-only' } } };
  const r = await runFinalCommentChecks(commentEvent(NO_DOC), map, { env: env(logDir), lookupIssue: fakeLookup({}) });
  assert.deepEqual([byId(r, 'S1-03').action, byId(r, 'S1-04').action], ['block', 'warn']);
});

test('不是定案留言、不是留言：不執行檢查，也不留紀錄', async () => {
  const logDir = tmp();
  const other = { session_id: 's1', tool_name: 'Bash', tool_input: { command: 'gh issue comment 5 --body "【審查】好"' } };
  assert.deepEqual(await runFinalCommentChecks(other, mapWith('block'), { env: env(logDir) }), []);
  assert.deepEqual(await runFinalCommentChecks({ session_id: 's1', tool_name: 'Bash', tool_input: { command: 'ls' } }, mapWith('block'), { env: env(logDir) }), []);
  assert.deepEqual(readJsonl(decisionLogPath(logDir, 's1')), []);
});

test('留言的解析：票號與全文，gh issue comment 與 gh api 兩種寫法', () => {
  assert.equal(issueNumberOf('gh issue comment 665 -R a/b --body "x 123"'), 665);
  assert.equal(issueNumberOf('gh issue comment -R a/b #12 --body-file f.md'), 12);
  assert.equal(issueNumberOf('gh api repos/a/b/issues/77/comments -f body=x'), 77);
  assert.equal(issueNumberOf('gh issue comment --body "x 123"'), null);
  const ops = finalCommentOps({ tool_name: 'Bash', tool_input: { command: "gh api repos/a/b/issues/77/comments -f body='【定案】\n## 文件\n不改，因為 X'" } });
  assert.equal(ops[0].issue, 77);
  assert.match(ops[0].body, /因為 X/);
});

// ---- 紀錄的寫入端 ----

test('skip-flow 寫使用者回覆的活動紀錄，轉送的訊息與子代理不寫；斜線提示的回覆排在載入之前', async () => {
  const logDir = tmp();
  const r = spawnSync(process.execPath, [path.join(here, 'skip-flow.mjs')], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '/mattpocock-skills:grilling 做這張票' }), encoding: 'utf8', env: env(logDir) });
  assert.equal(r.status, 0);
  spawnSync(process.execPath, [path.join(here, 'skip-flow.mjs')], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '<task-notification>done</task-notification>' }), encoding: 'utf8', env: env(logDir) });
  spawnSync(process.execPath, [path.join(here, 'skip-flow.mjs')], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '好', agent_id: 'sub1' }), encoding: 'utf8', env: env(logDir) });
  spawnSync(process.execPath, [path.join(here, 'skip-flow.mjs')], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'UserPromptSubmit', prompt: '我選 A' }), encoding: 'utf8', env: env(logDir) });
  const recs = readJsonl(loadLogPath(logDir, 's1')).map((x) => (x.type === 'load' ? `load:${x.skill}` : `${x.type}:${x.kind}`)).filter((x) => !x.startsWith('matt-read:'));
  assert.deepEqual(recs, ['activity:user-reply', 'load:grilling', 'activity:user-reply']);
});

test('load-recorder 寫提問的回答與術語表、決策紀錄的修改，其他檔案不寫', () => {
  const logDir = tmp();
  const post = (event) => spawnSync(process.execPath, [path.join(here, 'load-recorder.mjs')], { input: JSON.stringify({ session_id: 's1', hook_event_name: 'PostToolUse', cwd: '/repo', ...event }), encoding: 'utf8', env: env(logDir) });
  post({ tool_name: 'AskUserQuestion', tool_input: { questions: [] } });
  post({ tool_name: 'Edit', tool_input: { file_path: '/repo/GLOSSARY.md' } });
  post({ tool_name: 'Write', tool_input: { file_path: '/repo/docs/adr/0100-x.md' } });
  post({ tool_name: 'Edit', tool_input: { file_path: '/repo/src/a.ts' } });
  const recs = readJsonl(loadLogPath(logDir, 's1')).map((x) => x.kind);
  assert.deepEqual(recs, ['user-answer', 'doc-edit', 'doc-edit']);
});

// ---- hook 入口 ----

const gateRun = (event, logDir, map) => {
  const mapFile = path.join(logDir, 'map.json');
  fs.writeFileSync(mapFile, JSON.stringify(map));
  // PATH 只留 node 的資料夾：沒有 gh，S1-05 查不到 GitHub 而放行，測試不連線。
  return spawnSync(process.execPath, [GATE], { input: JSON.stringify(event), encoding: 'utf8', env: { PATH: path.dirname(process.execPath), HOME: logDir, SKILL_FLOW_LOG_DIR: logDir, SKILL_FLOW_MAP: mapFile } });
};

test('hook 入口：狀態是 block 時，2026-12-05 的案例結束碼 2，訊息寫在 stderr', () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling']]);
  const r = gateRun(commentEvent(FULL), logDir, mapWith('block'));
  assert.equal(r.status, 2);
  assert.match(r.stderr, /還沒有使用者的回覆/);
});

test('hook 入口：狀態是 log-only 時放行，並留判斷紀錄', () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling']]);
  const r = gateRun(commentEvent(FULL), logDir, mapWith('log-only'));
  assert.equal(r.status, 0);
  const recs = readJsonl(decisionLogPath(logDir, 's1')).filter((x) => String(x.type).startsWith('check:'));
  assert.ok(recs.some((x) => x.check === 'S1-03' && x.action === 'warn'));
});

test('hook 入口：照規則做的定案留言放行', () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling'], ['activity', 'user-reply']]);
  const r = gateRun(commentEvent(FULL), logDir, mapWith('block'));
  assert.equal(r.status, 0, r.stderr);
});

test('這個測試檔沒有寫進 repo 的紀錄資料夾', () => {
  const files = fs.existsSync(repoLoads) ? fs.readdirSync(repoLoads) : [];
  assert.ok(!files.some((f) => f === 's1.jsonl' || f === 's1.decisions.jsonl'));
});

test('createFinalCommentChecks 的三道檢查編號固定', () => {
  const c = createFinalCommentChecks({ lookupIssue: fakeLookup({}) });
  assert.deepEqual([c.s103.id, c.s104.id, c.s105.id], IDS);
});

// ---- 試跑：重放對話紀錄檔 ----

test('試跑重放：2026-12-05 的案例被擋下，使用者回覆與提問的回答讓同樣的操作放行', async () => {
  const dir = tmp();
  const line = (type, content, extra = {}) => JSON.stringify({ type, sessionId: 'sess-x', timestamp: '2026-12-05T10:00:00Z', message: { role: type, content }, ...extra });
  const finalCall = (id) => ({ type: 'tool_use', id, name: 'Bash', input: { command: `gh issue comment 5 --body "${NO_DOC.replace(/\n/g, ' ')}"`.replace('【定案】 ', '【定案】\n') } });
  const skill = { type: 'tool_use', id: 't1', name: 'Skill', input: { skill: 'mattpocock-skills:grilling' } };
  const replayed = (name, lines) => {
    fs.writeFileSync(path.join(dir, `${name}.jsonl`), `${lines.map((l) => l.replace('sess-x', name)).join('\n')}\n`);
  };
  replayed('bad', [line('user', '開始'), line('assistant', [skill]), line('assistant', [finalCall('t2')])]);
  replayed('replied', [line('assistant', [skill]), line('user', '我選 A'), line('assistant', [finalCall('t2')])]);
  replayed('answered', [
    line('assistant', [skill]),
    line('assistant', [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }]),
    line('assistant', [finalCall('t2')]),
  ]);
  replayed('answered2', [
    line('assistant', [skill]),
    line('assistant', [{ type: 'tool_use', id: 'q1', name: 'AskUserQuestion', input: {} }]),
    line('user', [{ type: 'tool_result', tool_use_id: 'q1', content: 'A' }]),
    line('assistant', [finalCall('t2')]),
  ]);
  const { default: s103 } = await import('./trial-check-s1-03.mjs');
  const r = await trialRun(s103, { dir, now: Date.parse('2026-12-06T00:00:00Z') });
  assert.deepEqual(r.blocks.map((b) => b.session).sort(), ['answered', 'bad']);
  assert.ok(r.blocks.every((b) => b.reason === 'no-user-reply'));
});

test('照對照表的狀態（block）與 enforce（true）：定案留言違規時 hook 入口結束碼 2', () => {
  const logDir = tmp();
  seed(logDir, [['load', 'grilling']]);
  const r = gateRun(commentEvent(NO_DOC), logDir, { ...REAL_MAP });
  assert.equal(REAL_MAP.enforce, true);
  assert.equal(r.status, 2);
});
