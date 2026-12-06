// #673 的測試：R-04 草案圖的全文或來源檔路徑必須在票上。接縫是 runStopChecks（主控結束回合的入口）與 extractProofActivities（活動偵測）。
// GitHub 的查詢與檔案存在的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { createDiagramDraftCheck, extractRepoPaths, hasFullText } from './diagram-draft-checks.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createStopChecks } from './stop-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-04': { status: 'block' } } };
const mapLog = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'R-04': { status: 'log-only' } } };

const SID = 's673';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-673-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stop = (extra = {}) => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo', ...extra });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });
const decisions = (dir) => readJsonl(decisionLogPath(dir, SID)).filter((d) => d.check === 'R-04');

const EXISTING = new Set(['docs/diagrams/drafts/609/decision-review.html', 'docs/diagrams/decided/700/flow.svg']);
const make = ({ comments = {}, unavailable = false } = {}) => [
  createDiagramDraftCheck({
    fetchComments: (n) => {
      if (unavailable) throw new GithubUnavailable();
      if (!(n in comments)) throw new GithubUnavailable('沒有假資料');
      return comments[n];
    },
    fileExists: (rel) => EXISTING.has(rel),
  }),
];

// #609 第一輪的真實形狀：留言只有三個選項的摘要，沒有圖上的全文，也沒有來源檔路徑。
const SUMMARY_ONLY = { body: ['輸入資料（還沒定案）：第一輪，2026-12-05。', '', '主控附選項圖（草案）提了一題：要不要保留這一關，範圍多大。三個選項：', '', '- 選項一：不另外設這一關。', '- 選項二：只查規格與定案的設計圖。', '- 選項三：每一種產出都查。'].join('\n') };
const WITH_PATH = { body: '草案圖（還沒定案）。來源檔：`docs/diagrams/drafts/609/decision-review.html`' };
const WITH_FULL_TEXT = { body: ['草案圖（還沒定案）。', '圖的全文：', '選項一：不另外設這一關', '選項二：只查規格與定案的設計圖', '選項三：每一種產出都查'].join('\n') };
const DECIDE = (answer, quote, extra = '') => ({ body: ['【定案】照建議。', `圖的答案：${answer}。使用者原話：「${quote}」`, extra].join('\n') });

// ---------- 會被擋下的案例（先寫案例，再寫檢查） ----------
test('#609 第一輪：派工單含 diagram-design 與票號，票上的留言只有摘要，主控結束回合，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 609: [SUMMARY_ONLY] } }), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /R-04/);
  assert.match(r.message, /#609/);
  assert.match(r.message, /缺/);
  assert.match(r.message, /補法/);
  assert.match(r.message, /docs\/diagrams\/drafts\/609\//);
  const d = decisions(dir);
  assert.equal(d[0].reason, 'no-draft-evidence');
  assert.equal(d[0].action, 'block');
});

test('#624 定案第 6 點：答「畫，不放圖冊」的定案留言沒有圖檔路徑，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 700 });
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 700: [DECIDE('畫，不放圖冊', '畫，不放圖冊')] } }), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /#700/);
  assert.match(r.message, /路徑/);
  assert.equal(decisions(dir)[0].reason, 'decided-no-path');
});

test('#624 定案第 6 點：答「畫，不放圖冊」，留言寫的路徑在 repo 裡不存在，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 700 });
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 700: [DECIDE('畫，不放圖冊', '畫，不放圖冊', '圖：`docs/diagrams/decided/700/missing.svg`')] } }), { env });
  assert.equal(r.block, true);
  assert.match(r.message, /不存在/);
  assert.equal(decisions(dir)[0].reason, 'decided-path-missing');
});

test('背景派工：工人還沒回報完成時不查，工人回報完成之後擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: true });
  const checks = make({ comments: { 609: [SUMMARY_ONLY] } });
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, false);
  assert.equal(decisions(dir)[0].reason, 'not-applicable');
  activity(dir, 'worker-done');
  assert.equal((await runStopChecks(stop(), mapBlock, checks, { env })).block, true);
});

// ---------- 照規則做而放行的案例 ----------
test('照規則做：票上有一則留言含存在的來源檔路徑，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  const r = await runStopChecks(stop(), mapBlock, make({ comments: { 609: [SUMMARY_ONLY, WITH_PATH] } }), { env });
  assert.equal(r.block, false);
  assert.equal(decisions(dir)[0].action, 'allow');
  assert.equal(decisions(dir)[0].reason, 'all-ok');
});

test('照規則做：票上有一則留言含圖上的全部文字，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  assert.equal((await runStopChecks(stop(), mapBlock, make({ comments: { 609: [WITH_FULL_TEXT] } }), { env })).block, false);
});

test('照規則做：答「畫，不放圖冊」，定案留言的圖檔路徑存在，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 700 });
  const c = DECIDE('畫，不放圖冊', '畫，不放圖冊', '圖：`docs/diagrams/decided/700/flow.svg`');
  assert.equal((await runStopChecks(stop(), mapBlock, make({ comments: { 700: [c] } }), { env })).block, false);
});

test('答「畫，放圖冊」或「不畫」的定案留言不需要圖檔路徑（由 S1-09 管）', async () => {
  for (const [answer, quote] of [['畫，放圖冊', '畫，放圖冊'], ['不畫', '不畫']]) {
    const { dir, env } = setup();
    activity(dir, 'decision-comment', { issue: 700 });
    assert.equal((await runStopChecks(stop(), mapBlock, make({ comments: { 700: [DECIDE(answer, quote)] } }), { env })).block, false, answer);
  }
});

test('這個對話沒有派過畫圖的工人、也沒送過定案留言：不適用', async () => {
  const { dir, env } = setup();
  assert.equal((await runStopChecks(stop(), mapBlock, make(), { env })).block, false);
  assert.equal(decisions(dir)[0].reason, 'not-applicable');
});

// ---------- 查不到 GitHub、狀態、範圍 ----------
test('查不到 GitHub：放行並留紀錄', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  const r = await runStopChecks(stop(), mapBlock, make({ unavailable: true }), { env });
  assert.equal(r.block, false);
  assert.equal(decisions(dir)[0].reason, 'github-unavailable');
  assert.equal(decisions(dir)[0].action, 'note');
});

test('狀態是 log-only：違規只記錄，不擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  const r = await runStopChecks(stop(), mapLog, make({ comments: { 609: [SUMMARY_ONLY] } }), { env });
  assert.equal(r.block, false);
  assert.equal(decisions(dir)[0].action, 'warn');
  assert.equal(decisions(dir)[0].status, 'log-only');
});

test('子代理的結束回合與還沒結束的回覆不查', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 609, background: false });
  const checks = make({ comments: { 609: [SUMMARY_ONLY] } });
  assert.equal((await runStopChecks(stop({ agent_id: 'a1' }), mapBlock, checks, { env })).block, false);
  assert.equal((await runStopChecks(stop({ turn_end: false }), mapBlock, checks, { env })).block, false);
});

// ---------- 判斷細節 ----------
test('路徑的認定：只認相對於 repo 的路徑，網址與絕對路徑不算', () => {
  assert.deepEqual(extractRepoPaths('見 `docs/a/b.html`、(docs/c.svg) 與 ./docs/d.png'), ['docs/a/b.html', 'docs/c.svg', 'docs/d.png']);
  assert.deepEqual(extractRepoPaths('https://example.com/x/y.png 與 /tmp/z.html 與 ~/w.svg'), []);
});

test('圖的全文：標記後面至少 3 行內容才算', () => {
  assert.equal(hasFullText(WITH_FULL_TEXT.body), true);
  assert.equal(hasFullText('圖的全文：\n只有一行'), false);
  assert.equal(hasFullText(SUMMARY_ONLY.body), false);
});

// 試跑誤擋 103f9993（#622）：留言用 Markdown 標題「選項圖（草案）的全文」，下面是圖上的全部文字。
const HEADING_FULL_TEXT = { body: ['輸入資料（還沒定案）：第一輪。', '', '## 選項圖（草案）的全文', '', '選項一：不另外設這一關', '選項二：只查規格與定案的設計圖', '選項三：每一種產出都查'].join('\n') };

test('試跑誤擋 103f9993（#622）：標題「選項圖（草案）的全文」加圖上的全部文字，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'diagram-dispatch', { issue: 622, background: false });
  assert.equal((await runStopChecks(stop(), mapBlock, make({ comments: { 622: [HEADING_FULL_TEXT] } }), { env })).block, false);
  assert.equal(decisions(dir)[0].reason, 'all-ok');
});

test('圖的全文：標題與單獨一行都認，一般句子提到「圖的全文」不認', () => {
  assert.equal(hasFullText(HEADING_FULL_TEXT.body), true);
  assert.equal(hasFullText('**圖的全文**\na\nb\nc'), true);
  assert.equal(hasFullText('這張圖的全文還沒貼，之後補。\na\nb\nc'), false);
  assert.equal(hasFullText('## 選項圖（草案）的全文\n只有一行'), false);
});

// ---------- 活動的偵測 ----------
const agent = (prompt, extra = {}) => ({ session_id: SID, hook_event_name: 'PostToolUse', tool_name: 'Agent', tool_input: { prompt, ...extra }, cwd: '/repo' });
const bash = (command) => ({ session_id: SID, hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, cwd: '/repo' });

test('活動偵測：派工單含 diagram-design 與票號，記一筆 diagram-dispatch，含票號與是否背景執行', () => {
  assert.deepEqual(extractProofActivities(agent('skill：diagram-design:diagram-design\n票號：#609'), REAL_MAP), [{ kind: 'diagram-dispatch', issue: 609, background: false }, { kind: 'worker-dispatch', issue: 609 }]);
  assert.deepEqual(extractProofActivities(agent('skill：diagram-design\n票號：#609', { run_in_background: true }), REAL_MAP), [{ kind: 'diagram-dispatch', issue: 609, background: true }, { kind: 'worker-dispatch', issue: 609 }]);
  assert.deepEqual(extractProofActivities({ ...agent('skill：diagram-design\n票號：#609'), tool_name: 'Task' }, REAL_MAP), [{ kind: 'diagram-dispatch', issue: 609, background: false }, { kind: 'worker-dispatch', issue: 609 }]);
});

test('活動偵測：沒有票號、不是 diagram-design 的派工單不記 diagram-dispatch，只記 worker-dispatch（#720）', () => {
  assert.deepEqual(extractProofActivities(agent('skill：diagram-design\n完成條件：畫圖'), REAL_MAP), [{ kind: 'worker-dispatch' }]);
  assert.deepEqual(extractProofActivities(agent('skill：tdd\n票號：#609'), REAL_MAP), [{ kind: 'worker-dispatch', issue: 609 }]);
});

test('活動偵測：定案留言記下票號', () => {
  assert.deepEqual(extractProofActivities(bash("gh issue comment 700 --body '【定案】照建議'"), REAL_MAP), [{ kind: 'comment-issue', issue: 700 }, { kind: 'decision-comment', issue: 700 }]);
});

// ---------- 登記與接線 ----------
test('對照表登記 R-04 的狀態是 block（試跑 39937 筆，擋下 198 筆、13 個對話，主控判斷皆為該擋，誤擋 1 個已修），結束回合的清單有 R-04', () => {
  assert.equal(REAL_MAP.checks['R-04'].status, 'block');
  assert.ok(createStopChecks().some((c) => c.id === 'R-04'));
});

test('README 的檢查表有 R-04 一列', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /\| R-04（#673/);
});
