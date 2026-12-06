// #675 的測試：S1-07 使用者回答提問後，答案必須寫到票上。接縫是 runStopChecks（結束回合）。
// 程式只查有沒有送出票的留言，不連 GitHub。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAnswerCheck, isAnswerPrompt } from './answer-checks.mjs';
import { runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';
import { recordUserReply } from './skip-flow.mjs';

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
  act(dir, 'user-reply', { answerLike: true }); // 使用者回答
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
  act(dir, 'user-reply', { answerLike: true });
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
  act(dir, 'user-reply', { answerLike: true });
  const r = await runStopChecks(stop(), mapBlock, checks(), { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'no-answer');
});

test('清單項目 - Q3 照建議 不算提問，使用者之後的提示不算回答，放行', async () => {
  const { dir, env } = setup();
  act(dir, 'comment-issue', { issue: 675 });
  await runStopChecks(stop('- Q3 照建議'), mapBlock, checks(), { env });
  act(dir, 'user-reply', { answerLike: true });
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

test('對照表登記 S1-07 是 block（試跑 40051 筆，擋下 3 個回合，經判斷都是該擋；先前 21 筆誤擋已修），結束回合清單有它', () => {
  assert.equal(REAL_MAP.checks['S1-07'].status, 'block');
  assert.ok(createStopChecks().some((c) => c.id === 'S1-07'));
});

test('README 的檢查表有 S1-07 一列', () => {
  assert.match(fs.readFileSync(path.join(here, 'README.md'), 'utf8'), /\| S1-07（#675/);
});

// ---------- 用詞判斷（試跑 24 筆，經判斷 21 筆誤擋；提示的真實形狀取開頭） ----------
const NOT_ANSWER = [
  '這四題我看不懂，去調研全世界的做法再回來告訴我',
  'Q3 不太懂，所以我如果同時是屋主，告訴我選單與內容的變化',
  '這兩題我看不懂差異，給我一個白話說明對我的影響',
  '還是看不懂，Q2 到底是什麼',
  '你的意思是，雖然現在已經可以用，還是要改嗎',
  '這個是寫手冊發現的嗎？若是的話先忽略',
  '關於剛剛改的交接形式，儀表板說這張需求做完了，但我看起來沒有',
  '關掉 #217',
  '1. 我以為案件是獨立的，為什麼會有 C 這個做法，去調研一下，四個看起來都很怪',
  '<command-name>/mattpocock-skills:wait-what</command-name>',
  '/mattpocock-skills:wait-what Q1 可以',
  'Q1 到 Q5 ，給我架構圖或其他好理解的方式。這塊我比較沒有辦法確定',
];
const ANSWER = [
  'Q1：我記得這個是一個管理方式？依照台灣的做法進行',
  'Q6 到 Q10 都可以，但 Q9/10 這邊預計怎麼處理？',
  '照建議',
  '同意，選二',
];
for (const p of NOT_ANSWER) test(`試跑誤擋：提問之後的提示不是回答「${p.slice(0, 14)}」`, () => assert.equal(isAnswerPrompt(p, REAL_MAP), false));
for (const p of ANSWER) test(`試跑：提問之後的提示是回答「${p.slice(0, 14)}」`, () => assert.equal(isAnswerPrompt(p, REAL_MAP), true));

test('兩組詞放在對照表，調整詞就改變判斷', () => {
  const map = { answerWords: { notAnswer: [], answer: ['行'] } };
  assert.equal(isAnswerPrompt('這樣行', map), true);
  assert.equal(isAnswerPrompt('關掉 #217', map), false);
});

test('使用者的提示寫成活動 user-reply，只記是不是回答，不記內容', () => {
  const { dir } = setup();
  recordUserReply(dir, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: 'Q6 到 Q10 都可以' }, REAL_MAP);
  recordUserReply(dir, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt: '關掉 #217' }, REAL_MAP);
  const recs = readJsonl(loadLogPath(dir, SID)).filter((r) => r.kind === 'user-reply');
  assert.deepEqual(recs.map((r) => r.answerLike), [true, false]);
  assert.equal(JSON.stringify(recs).includes('217'), false);
});

test('提問之後的提示不是回答：結束回合放行；是回答：擋下', async () => {
  for (const [prompt, blocks] of [['關掉 #217', false], ['Q6 到 Q10 都可以', true]]) {
    const { dir, env } = setup();
    act(dir, 'comment-issue', { issue: 675 });
    await runStopChecks(stop(Q1), mapBlock, checks(), { env });
    recordUserReply(dir, { session_id: SID, hook_event_name: 'UserPromptSubmit', prompt }, REAL_MAP);
    assert.equal((await runStopChecks(stop(), mapBlock, checks(), { env })).block, blocks, prompt);
  }
});
