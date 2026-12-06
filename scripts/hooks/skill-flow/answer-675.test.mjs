// #675 的測試：S1-07 使用者回答提問後，答案必須寫到票上。接縫是 runStopChecks（結束回合）。
// 程式只查有沒有送出票的留言，不連 GitHub。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAnswerCheck } from './answer-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-07': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-07': { status: 'log-only' } } };

const SID = 's675';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-675-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stop = (reply = '好。', extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', last_assistant_message: reply, ...extra });
const act = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop('')), kind, ...extra });
const Q1 = '**Q1** 圖要不要放圖冊？\n建議：放。';
const checks = () => [createAnswerCheck()];
const lastDecision = (dir) => readJsonl(decisionLogPath(dir, SID)).at(-1);

// ---------- 會被擋下的案例 ----------
test('假操作（無真實案例）：使用者回答 Q1 後，主控結束回合，中間沒有票的留言，擋下', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 }); // 提問已寫到票上（R-05）
  const asked = await runStopChecks(stop(Q1), mapBlock, checks(), { env }); // 主控問 Q1，結束回合
  assert.equal(asked.block, false);
  act(dir, 'user-reply'); // 使用者回答
  const r = await runStopChecks(stop('收到，我照做。'), mapBlock, checks(), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S1-07/);
  assert.match(r.message, /#675/);
  assert.match(r.message, /補法/);
  const d = lastDecision(dir);
  assert.equal(d.check, 'S1-07');
  assert.equal(d.reason, 'answer-not-in-ticket');
  assert.equal(d.action, 'block');
});

test('假操作（無真實案例）：提問工具的回答之後，結束回合，中間沒有票的留言，擋下', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  const r = await runStopChecks(stop(), mapBlock, checks(), { env });
  assert.equal(r.block, true);
  assert.equal(lastDecision(dir).reason, 'answer-not-in-ticket');
});

test('假操作（無真實案例）：回答之前的留言不算，回答之後沒有新留言，擋下', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer'); // 第二次回答
  const r = await runStopChecks(stop(), mapBlock, checks(), { env });
  assert.equal(r.block, true);
});

test('狀態是 log-only 時，違規只記錄不擋下', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  const r = await runStopChecks(stop(), mapLog, checks(), { env });
  assert.equal(r.block, false);
  const d = lastDecision(dir);
  assert.equal(d.action, 'warn');
  assert.equal(d.reason, 'answer-not-in-ticket');
});

// ---------- 照規則做而放行的案例 ----------
test('使用者回答後，主控先送出票的留言再結束回合，放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  await runStopChecks(stop(Q1), mapBlock, checks(), { env });
  act(dir, 'user-reply');
  act(dir, 'comment-issue', { issue: 675 }); // 把答案寫到票上
  const r = await runStopChecks(stop('已記到票上。'), mapBlock, checks(), { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'answer-in-ticket');
});

test('被擋下後補送留言，再結束回合，放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, true);
  act(dir, 'comment-issue', { issue: 675 });
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, false);
});

test('使用者的提示不是回答提問（上一則回覆沒有提問），放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  await runStopChecks(stop('做完了，沒有要問的。'), mapBlock, checks(), { env });
  act(dir, 'user-reply');
  const r = await runStopChecks(stop(), mapBlock, checks(), { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'no-answer');
});

test('清單項目 - Q3 照建議 不算提問，使用者之後的提示不算回答，放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  await runStopChecks(stop('- Q3 照建議'), mapBlock, checks(), { env });
  act(dir, 'user-reply');
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, false);
});

test('還沒有票的工作不受約束：對話沒送出過票的留言，放行', async () => {
  const { dir, env } = setup();
  act(dir, 'user-answer');
  const r = await runStopChecks(stop(), mapBlock, checks(), { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'no-ticket');
});

test('子代理的回報與不是回合結尾的回覆不查', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  const check = createAnswerCheck();
  assert.equal((await runCheck(check, stop('x', { agent_id: 'a1' }), mapBlock, { env })).reason, 'not-applicable');
  assert.equal((await runCheck(check, stop('x', { turn_end: false }), mapBlock, { env })).reason, 'not-applicable');
});

test('同一個回合最多擋 2 次，之後放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  act(dir, 'user-answer');
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, true);
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, true);
  assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, false);
});

// ---------- 接線 ----------
test('主控結束回合的回覆有提問，記一筆活動 question-asked；沒有提問不記；子代理不記', async () => {
  const { dir, env } = setup();
  await runStopChecks(stop('好。'), mapBlock, [], { env });
  await runStopChecks(stop(Q1, { agent_id: 'a1' }), mapBlock, [], { env });
  assert.equal(readJsonl(loadLogPath(dir, SID)).filter((r) => r.kind === 'question-asked').length, 0);
  await runStopChecks(stop(Q1), mapBlock, [], { env });
  const rec = readJsonl(loadLogPath(dir, SID)).filter((r) => r.kind === 'question-asked');
  assert.equal(rec.length, 1);
  assert.ok(rec[0].ts);
  assert.equal(JSON.stringify(rec[0]).includes('圖冊'), false, '紀錄不含提問的內容');
});

test('對照表登記 S1-07 的狀態，結束回合清單有它', () => {
  assert.equal(REAL_MAP.checks['S1-07'].status, 'log-only');
  assert.ok(createStopChecks().some((c) => c.id === 'S1-07'));
});

test('README 的檢查表有 S1-07 一列', () => {
  assert.match(fs.readFileSync(path.join(here, 'README.md'), 'utf8'), /\| S1-07（#675/);
});
