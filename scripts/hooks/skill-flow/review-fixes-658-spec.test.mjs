// 整合分支 spec-658 的審查修正：規格與試跑程式（第 9 到 14 條）的測試。
// 查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR），不寫進 repo。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { createAtlasPublishCheck } from './atlas-fresh-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { checkCompletion } from './completion-checks.mjs';
import { createErrorLogCheck } from './error-log-checks.mjs';
import { GithubUnavailable } from './gh-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createProofChecks, ROW_CONDITIONS } from './proof-checks.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const read = (f) => fs.readFileSync(path.join(here, f), 'utf8');
const REAL_MAP = JSON.parse(read('skill-map.json'));
const REPO_ROOT = path.resolve(here, '../../..');

// ---------- 第 9 條：發佈設計圖冊的頁面之前，S1-09 也要通過 ----------
const SID = 's658-9';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-658-s109-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const publishEvent = () => ({
  session_id: SID,
  hook_event_name: 'PreToolUse',
  tool_name: 'mcp__claude-artifacts__publish_files',
  tool_input: { files: [{ as: 'index.html', path: path.join(REPO_ROOT, 'docs/design-atlas/index.html') }] },
  cwd: REPO_ROOT,
});
const decisionActivity = (dir, issue) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', publishEvent()), kind: 'decision-comment', ...(issue ? { issue } : {}) });
const ATLAS_ROWS = (basis) => ['# rent-poc 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', `| D-20 | 流程 | 標題 | 問題 | 定案 | \`docs/design-atlas/diagrams/x\` | ${basis} |`, ''].join('\n');
const DRAW_ATLAS = { body: '【定案】照建議。\n圖的答案：畫，放圖冊。使用者原話：「畫，放進去」' };
const mapS109 = (status) => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-09': { status } } });

test('第 9 條：這個對話送過定案留言的票答「畫，放圖冊」，圖冊目錄沒有那張票，發佈頁面被擋下', async () => {
  const { dir, env } = setup();
  decisionActivity(dir, 605);
  const check = createAtlasPublishCheck({ fetchComments: () => [DRAW_ATLAS], readAtlas: () => ATLAS_ROWS('#999') });
  const r = await runCheck(check, publishEvent(), mapS109('block'), { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'not-in-atlas');
  assert.match(r.message, /發佈被擋下（S1-09）/);
  assert.match(r.message, /#605/);
  const logged = await runCheck(check, publishEvent(), mapS109('log-only'), { env });
  assert.equal(logged.action, 'warn');
});

test('第 9 條：目錄有那張票放行；答案不是「畫，放圖冊」放行；這個對話沒送過定案留言放行；不是圖冊頁面不適用', async () => {
  const { dir, env } = setup();
  const ok = createAtlasPublishCheck({ fetchComments: () => [DRAW_ATLAS], readAtlas: () => ATLAS_ROWS('#605') });
  assert.equal((await runCheck(ok, publishEvent(), mapS109('block'), { env })).reason, 'no-decision-ticket');
  decisionActivity(dir, 605);
  assert.equal((await runCheck(ok, publishEvent(), mapS109('block'), { env })).action, 'allow');
  const noAtlas = createAtlasPublishCheck({ fetchComments: () => [{ body: '【定案】照建議。\n圖的答案：不畫。使用者原話：「不用畫」' }], readAtlas: () => ATLAS_ROWS('#999') });
  assert.equal((await runCheck(noAtlas, publishEvent(), mapS109('block'), { env })).action, 'allow');
  const other = { ...publishEvent(), tool_input: { files: [{ as: 'x.html', path: '/tmp/none.html' }] } };
  assert.equal((await runCheck(ok, other, mapS109('block'), { env })).reason, 'not-applicable');
});

test('第 9 條：查不到 GitHub 時放行並留 github-unavailable；工具閘門在發佈頁面時跑它', async () => {
  const { dir, env } = setup();
  decisionActivity(dir, 605);
  const down = createAtlasPublishCheck({
    fetchComments: () => {
      throw new GithubUnavailable();
    },
    readAtlas: () => ATLAS_ROWS('#999'),
  });
  const r = await runCheck(down, publishEvent(), mapS109('block'), { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.match(read('tool-gate.mjs'), /createAtlasPublishCheck/);
});

// ---------- 第 10 條：S1-06 的 ROW_CONDITIONS 有「出錯紀錄」列 ----------
const REGISTRY = (errorLogRow) =>
  [
    '# 證明登記表',
    '',
    '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
    '| -- | -- | -- | -- | -- | -- |',
    '| 產品 demo | 程式碼 | Done 時 | 看不到 | Cloud Run | `docs/deployment.md` |',
    errorLogRow,
    '',
    '## 生效狀態',
  ].join('\n');
const ROW_NOT_IN_EFFECT = '| 出錯紀錄：每次出錯屬於哪一類 | 尚未補齊 | 尚未補齊 | 尚未補齊 | 尚未建立 | 尚未補齊 |';
const ROW_IN_EFFECT = '| 出錯紀錄：每次出錯屬於哪一類 | 回顧留言 | 每次回顧之後 | 回顧留言沒有對應的一筆 | `docs/agents/error-log.md` | `docs/agents/workflow.md` |';
const EMPTY_LOG = '| 日期 | 錯的內容 | 類別 | 處理方式 | 案例的名稱 | 同一類第幾次發生 | 狀態 | 來源的回顧留言 |\n| -- | -- | -- | -- | -- | -- | -- | -- |\n';
const mapStop = (s209) => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'block' }, 'S2-09': { status: s209 }, 'S2-01': { status: 'log-only' }, 'S2-03': { status: 'log-only' } } });
const stopEvent = () => ({ session_id: 's658-10', hook_event_name: 'Stop', cwd: '/repo' });
const retroActivity = (dir) => appendRecord(loadLogPath(dir, 's658-10'), { ...baseRecord('activity', stopEvent()), kind: 'retro-comment', issue: 622, commentId: '7441274508' });
const demoOk = { readList: () => ({ features: [] }), fetchFacts: async () => ({}), fetchMergeCommits: async () => ({}), fetchInDemo: async () => ({}), fetchDeploy: async () => ({ conclusion: 'success', status: 'completed' }) };

test('第 10 條：ROW_CONDITIONS 有「出錯紀錄」列，只在結束回合查', () => {
  const row = ROW_CONDITIONS.find((c) => c.key === '出錯紀錄');
  assert.ok(row);
  assert.deepEqual(row.phases, ['stop']);
});

test('第 10 條：登記表的出錯紀錄列生效、S2-09 是 block：回顧留言沒有對應的一筆，S1-06 擋下，訊息帶 S1-06 與出錯紀錄', async () => {
  const { dir, env } = setup();
  retroActivity(dir);
  const s106 = createProofChecks({ readRegistry: () => REGISTRY(ROW_IN_EFFECT), errorLog: { readLog: () => EMPTY_LOG }, demo: demoOk }).s106;
  const r = await runCheck(s106, stopEvent(), mapStop('block'), { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /S1-06，出錯紀錄/);
  assert.match(r.message, /7441274508/);
});

test('第 10 條：登記表的出錯紀錄列還沒生效時，S1-06 不動作；S2-09 是 log-only 時 S1-06 也不擋', async () => {
  const { dir, env } = setup();
  retroActivity(dir);
  const off = createProofChecks({ readRegistry: () => REGISTRY(ROW_NOT_IN_EFFECT), errorLog: { readLog: () => EMPTY_LOG }, demo: demoOk }).s106;
  assert.equal((await runCheck(off, stopEvent(), mapStop('block'), { env })).action, 'allow');
  const on = createProofChecks({ readRegistry: () => REGISTRY(ROW_IN_EFFECT), errorLog: { readLog: () => EMPTY_LOG }, demo: demoOk }).s106;
  assert.equal((await runCheck(on, stopEvent(), mapStop('log-only'), { env })).action, 'allow');
});

test('第 10 條：列生效、S2-09 是 block 時，S2-09 自己回報 covered-by-s1-06，一個回合不擋兩次；列沒生效時 S2-09 自己擋', async () => {
  const { dir, env } = setup();
  retroActivity(dir);
  const withRow = (row) => createStopChecks({ readRegistry: () => REGISTRY(row), readLog: () => EMPTY_LOG, demo: demoOk }).filter((c) => c.id === 'S2-09');
  const covered = await runStopChecks(stopEvent(), mapStop('block'), withRow(ROW_IN_EFFECT), { env });
  assert.equal(covered.block, false);
  const own = await runStopChecks(stopEvent(), mapStop('block'), withRow(ROW_NOT_IN_EFFECT), { env });
  assert.equal(own.block, true);
});

// ---------- 第 11 條：回顧留言有「出錯紀錄：沒有新增」一行時，S2-09 放行並留紀錄 ----------
const SID11 = 's658-11';
const stop11 = () => ({ session_id: SID11, hook_event_name: 'Stop', cwd: '/repo', last_assistant_message: '好。' });
const retroPost = (extraLine) => ({
  session_id: SID11,
  hook_event_name: 'PostToolUse',
  tool_name: 'Bash',
  cwd: '/repo',
  tool_input: { command: `gh issue comment 700 -R champagne5722/rent-poc --body "$(cat <<'EOF'\n【回顧】2026-12-06，對象是解這張票的對話。\n${extraLine}\nEOF\n)"` },
  tool_response: { stdout: 'https://github.com/champagne5722/rent-poc/issues/700#issuecomment-7500000001\n' },
});
const sendRetro11 = (dir, extraLine) => {
  for (const a of extractProofActivities(retroPost(extraLine), REAL_MAP, '/repo')) appendRecord(loadLogPath(dir, SID11), { ...baseRecord('activity', stop11()), ...a });
};
const errorLogCheck = (log = EMPTY_LOG) => createErrorLogCheck({ readLog: () => log });
const mapS209 = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-09': { status: 'block' } } };
const decisionsOf = (dir) => {
  const f = decisionLogPath(dir, SID11);
  return fs.existsSync(f) ? fs.readFileSync(f, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
};

test('第 11 條：回顧留言有一行「出錯紀錄：沒有新增」，出錯紀錄沒有對應的一筆，S2-09 放行，判斷紀錄寫原因代號 no-new-error-declared', async () => {
  const { dir, env } = setup();
  sendRetro11(dir, '出錯紀錄：沒有新增');
  const r = await runCheck(errorLogCheck(), stop11(), mapS209, { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'no-new-error-declared');
  assert.equal(decisionsOf(dir).at(-1).reason, 'no-new-error-declared');
});

test('第 11 條：沒有那一行，或那一行是別的字，仍然擋下；訊息教主控加那一行，不再叫使用者寫 [skip-flow]', async () => {
  const { dir, env } = setup();
  sendRetro11(dir, '出錯紀錄：沒有新增嗎');
  sendRetro11(dir, '本次沒有出錯');
  const r = await runCheck(errorLogCheck(), stop11(), mapS209, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'retro-not-in-error-log');
  assert.match(r.message, /出錯紀錄：沒有新增/);
  assert.doesNotMatch(r.message, /skip-flow/);
});

test('第 11 條：一則回顧留言宣告沒有新增，另一則沒有，只有沒宣告的那則要求有一筆', async () => {
  const { dir, env } = setup();
  sendRetro11(dir, '出錯紀錄：沒有新增');
  appendRecord(loadLogPath(dir, SID11), { ...baseRecord('activity', stop11()), kind: 'retro-comment', issue: 701, commentId: '7500000002' });
  const r = await runCheck(errorLogCheck(), stop11(), mapS209, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /7500000002/);
  assert.doesNotMatch(r.message, /7500000001/);
});

test('第 11 條：retro 的完成檢查也認這一行', async () => {
  const comments = async () => ['【回顧】2026-12-06\nTool economy 太貴\n出錯紀錄：沒有新增'];
  const r = await checkCompletion({ skill: 'retro', report: '結論寫在票上', source: 700, fetchComments: comments, loaded: ['writing-for-agents'], readFile: () => EMPTY_LOG });
  assert.deepEqual(r, { ok: true, missing: [] });
  const without = await checkCompletion({ skill: 'retro', report: '結論寫在票上', source: 700, fetchComments: async () => ['【回顧】2026-12-06\nTool economy 太貴'], loaded: ['writing-for-agents'], readFile: () => EMPTY_LOG });
  assert.equal(without.ok, false);
});

// ---------- 第 12 條：出錯紀錄的案例已寫好 ----------
test('第 12 條：出錯紀錄不再有「尚未做（S2-07」，案例是 decision-audit-685.test.mjs 裡找得到的名稱', () => {
  const log = fs.readFileSync(path.join(REPO_ROOT, 'docs/agents/error-log.md'), 'utf8');
  assert.doesNotMatch(log, /尚未做（S2-07/);
  const name = '主控把定案圖的草案交給使用者之前，這張圖沒有不過期的報告：結束回合擋下';
  assert.equal(log.split(name).length - 1, 2);
  assert.ok(read('decision-audit-685.test.mjs').includes(`test('${name}'`));
});

// ---------- 第 14 條：試跑程式不重複算同一個操作 ----------
const { trialRun } = await import('./trial-run.mjs');
test('第 14 條：同一個對話的同一個工具呼叫出現在兩個紀錄檔，只算一次', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-658-14-'));
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const call = (sessionId, ts, id, command) => JSON.stringify({ type: 'assistant', sessionId, timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', id, name: 'Bash', input: { command } }] } });
  const dup = call('sess-x', '2026-12-05T10:00:00Z', 'toolu_01', '危險');
  fs.writeFileSync(path.join(proj, 'a.jsonl'), `${dup}\n${call('sess-x', '2026-12-05T10:01:00Z', 'toolu_02', 'ls')}\n`);
  fs.writeFileSync(path.join(proj, 'b.jsonl'), `${dup}\n${call('sess-x', '2026-12-05T10:02:00Z', 'toolu_03', '危險')}\n`);
  const demo = { id: 'DEMO-14', evaluate: (e) => (JSON.stringify(e.tool_input ?? '').includes('危險') ? { violation: true, reason: 'demo-danger' } : { violation: false, reason: 'ok' }) };
  const r = await trialRun(demo, { dir, days: 7, now: Date.parse('2026-12-06T12:00:00Z') });
  assert.equal(r.events, 3);
  assert.equal(r.blocked, 2);
  assert.deepEqual(r.blocks.map((b) => b.ts), ['2026-12-05T10:00:00.000Z', '2026-12-05T10:02:00.000Z']);
});

test('第 14 條：識別碼不同的呼叫都算；沒有工具呼叫識別碼的行照舊都算', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-658-14b-'));
  const proj = path.join(dir, 'proj');
  fs.mkdirSync(proj);
  const call = (sessionId, ts, id, command) => JSON.stringify({ type: 'assistant', sessionId, timestamp: ts, message: { role: 'assistant', content: [{ type: 'tool_use', ...(id ? { id } : {}), name: 'Bash', input: { command } }] } });
  fs.writeFileSync(path.join(proj, 'a.jsonl'), `${call('s1', '2026-12-05T10:00:00Z', 't1', '危險')}\n${call('s2', '2026-12-05T10:00:00Z', 't1', '危險')}\n${call('s3', '2026-12-05T10:00:00Z', null, '危險')}\n`);
  fs.writeFileSync(path.join(proj, 'b.jsonl'), `${call('s3', '2026-12-05T10:00:00Z', null, '危險')}\n`);
  const demo = { id: 'DEMO-14', evaluate: (e) => (JSON.stringify(e.tool_input ?? '').includes('危險') ? { violation: true, reason: 'demo-danger' } : { violation: false, reason: 'ok' }) };
  const r = await trialRun(demo, { dir, days: 7, now: Date.parse('2026-12-06T12:00:00Z') });
  assert.equal(r.blocked, 4);
});

test('第 11 條：workflow.md 改成加一行的做法，沒有「請使用者用 [skip-flow] 放行」；README 寫明這一行由主控加', () => {
  const workflow = fs.readFileSync(path.join(REPO_ROOT, 'docs/agents/workflow.md'), 'utf8');
  assert.match(workflow, /出錯紀錄：沒有新增/);
  assert.doesNotMatch(workflow, /回顧沒有找到出錯時，不需要記。請使用者用/);
  const line = read('README.md').split('\n').find((l) => l.startsWith('| S2-09（'));
  assert.match(line, /出錯紀錄：沒有新增/);
  assert.match(line, /主控加/);
  assert.match(line, /no-new-error-declared/);
});
