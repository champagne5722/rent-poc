// #674 的測試：R-05 主控問使用者的每一題，票上必須有全文。接縫是 runStopChecks（結束回合）與 runCheck（提問工具）。
// GitHub 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { questionParagraphs } from './basis-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createQuestionChecks } from './ticket-text-checks.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-05': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-05': { status: 'log-only' } } };

const SID = 's674';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-674-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stop = (reply, extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', last_assistant_message: reply, ...extra });
const ask = (questions) => ({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion', cwd: '/repo', tool_input: { questions } });
const commented = (dir, issue) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop('')), kind: 'comment-issue', issue });
const make = ({ comments = {}, unavailable = false } = {}) =>
  createQuestionChecks({
    fetchComments: (n) => {
      if (unavailable || !(n in comments)) throw new GithubUnavailable();
      return comments[n].map((body) => ({ body }));
    },
  }).r05;

const Q1 = '**Q1** 圖要不要放圖冊？\n建議：放。理由：使用者要在圖冊看到定案的圖。';

// ---------- 會被擋下的案例 ----------
test('#622 第二輪：回覆的提問有一句理由沒有寫到票上，結束回合擋下', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const check = make({ comments: { 622: ['**Q1** 圖要不要放圖冊？\n建議：放。'] } });
  const r = await runStopChecks(stop(`先說明。\n\n${Q1}\n\n其他說明。`), mapBlock, [check], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /R-05/);
  assert.match(r.message, /Q1/);
  assert.match(r.message, /補法/);
  assert.match(r.message, /#622/);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].reason, 'question-not-in-ticket');
  assert.equal(d[0].action, 'block');
});

test('#622 第二輪：提問工具的選項文字沒有先寫到票上，擋下，並說明整個呼叫沒有執行', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const check = make({ comments: { 622: ['提問：要不要放圖冊？選項：放'] } });
  const r = await runCheck(check, ask([{ question: '要不要放圖冊？', options: [{ label: '放', description: '放進圖冊' }, { label: '不放', description: '只留資料夾' }] }]), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /R-05/);
  assert.match(r.message, /不放/);
  assert.match(r.message, /沒有執行/);
  assert.match(r.message, /補法/);
  assert.equal(r.reason, 'ask-text-not-in-ticket');
});

test('狀態是 log-only 時，違規只記錄不擋下', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const r = await runStopChecks(stop(Q1), mapLog, [make({ comments: { 622: ['無關'] } })], { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].action, 'warn');
  assert.equal(d[0].reason, 'question-not-in-ticket');
});

// ---------- 照規則做而放行的案例 ----------
test('提問全文在票的留言，只差空白與全形半形標點，結束回合放行', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const comment = '【提案】\n\n**Q1**  圖要不要放圖冊?\n建議:放。理由:使用者要在圖冊看到定案的圖。';
  const reply = '**Q1** 圖要不要放圖冊？\n建議：放。理由：使用者要在圖冊看到定案的圖。';
  const r = await runStopChecks(stop(reply), mapBlock, [make({ comments: { 622: [comment] } })], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'questions-in-ticket');
});

test('提問工具的題目與每個選項都在票上，放行', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const comment = '題目：要不要放圖冊？\n- 放：放進圖冊\n- 不放：只留資料夾';
  const r = await runCheck(make({ comments: { 622: [comment] } }), ask([{ question: '要不要放圖冊？', options: [{ label: '放', description: '放進圖冊' }, { label: '不放', description: '只留資料夾' }] }]), mapBlock, { env });
  assert.equal(r.action, 'allow');
});

test('清單項目 - Q3 照建議 不算提問，放行', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const r = await runStopChecks(stop('- Q3 照建議\n* Q1 不變\n1. Q2 好'), mapBlock, [make({ comments: { 622: ['無關'] } })], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-question');
});

test('還沒有票的工作不受約束：沒送出過票的留言，放行', async () => {
  const { env, dir } = setup();
  const r = await runStopChecks(stop(Q1), mapBlock, [make()], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-ticket');
  const a = await runCheck(make(), ask([{ question: '要不要？', options: [{ label: '要' }] }]), mapBlock, { env });
  assert.equal(a.action, 'allow');
  assert.equal(a.reason, 'no-ticket');
});

test('查不到 GitHub 時放行並留紀錄', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const r = await runStopChecks(stop(Q1), mapBlock, [make({ unavailable: true })], { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID));
  assert.equal(d[0].reason, 'github-unavailable');
  assert.equal(d[0].action, 'note');
});

test('子代理的回報與不是回合結尾的回覆不查', async () => {
  const { dir, env } = setup();
  commented(dir, 622);
  const check = make({ comments: { 622: ['無關'] } });
  assert.equal((await runCheck(check, stop(Q1, { agent_id: 'a1' }), mapBlock, { env })).reason, 'not-applicable');
  assert.equal((await runCheck(check, stop(Q1, { turn_end: false }), mapBlock, { env })).reason, 'not-applicable');
  assert.equal((await runCheck(check, { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'ls' } }, mapBlock, { env })).reason, 'not-applicable');
});

// ---------- 共用的判斷與接線 ----------
test('提問段落：到空行、下一個提問或標題為止；清單項目不算', () => {
  const text = '前言\n**Q1** 甲\n建議：乙\n\n說明\n### Q2 丙\n- 選項\n## 標題\n- Q3 不算';
  assert.deepEqual(questionParagraphs(text), ['**Q1** 甲\n建議：乙', '### Q2 丙\n- 選項']);
});

test('送出票的留言記一筆活動 comment-issue，帶票號', () => {
  const acts = extractProofActivities({ tool_name: 'Bash', cwd: '/repo', tool_input: { command: 'gh issue comment 622 --body "x"' } }, REAL_MAP);
  assert.deepEqual(acts, [{ kind: 'comment-issue', issue: 622 }]);
  const def = extractProofActivities({ tool_name: 'Bash', cwd: '/repo', tool_input: { command: 'gh issue comment 622 --body "【定案】x"' } }, REAL_MAP);
  assert.deepEqual(def.map((a) => a.kind).sort(), ['comment-issue', 'decision-comment']);
});

test('對照表登記 R-05 是 block（試跑 39913 筆，擋下 29 筆，經判斷都是該擋），結束回合清單有它', () => {
  assert.equal(REAL_MAP.checks['R-05'].status, 'block');
  assert.ok(createStopChecks().some((c) => c.id === 'R-05'));
});

test('README 的檢查表有 R-05 一列', () => {
  assert.match(fs.readFileSync(path.join(here, 'README.md'), 'utf8'), /\| R-05（#674/);
});

test('試跑誤擋（#674）：不加粗也不是標題的行首 Q 加數字是引用，不算提問', () => {
  for (const t of ['Q1 的選項圖已送上。我打開 PNG 逐格對過。', 'Q3、Q4 與「專案進度用現有兩個成品」已記到票上。', 'Q1 照建議選「選項二」嗎？', 'Q1 選兩份、Q2 選 C，都照建議嗎？']) {
    assert.deepEqual(questionParagraphs(t), [], t);
  }
  assert.equal(questionParagraphs('**Q1 - 標題**\n內文').length, 1);
  assert.equal(questionParagraphs('## Q5：標題').length, 1);
  assert.equal(questionParagraphs('## **Q5** 標題').length, 1);
});
