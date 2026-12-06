// #720 的測試：專案進度的檢查（S2-01 與 S1-06 的專案進度列）只在產品相關的更新時觸發。
// 接縫：結束回合的入口 runStopChecks（注入假的功能清單、票資料、上層票查詢與 PR 檔案查詢），
// 以及活動紀錄的寫入 extractProofActivities（用工具事件）。不連線。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { GithubUnavailable } from './check-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createProofChecks } from './proof-checks.mjs';
import { buildPayload, computeSheetRows, digestPayload, recordWrite } from './progress-sheet.mjs';
import { createProgressCheck } from './progress-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const MAP = { ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-01': { status: 'block' }, 'S1-06': { status: 'block' } } };
const SID = 's720';
const stop = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-720-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });
const lastDecision = (dir) => {
  const lines = fs.readFileSync(decisionLogPath(dir, SID), 'utf8').trim().split('\n');
  return JSON.parse(lines.at(-1));
};

// 功能清單：規格票 10 與 20。#11 是 #10 的子票。#714 的上層是 #713（不在清單），#801 沒有上層票。
const LIST = { features: [{ id: 'F1', goal: 'g', name: 'n', phase: 'Phase 1', note: '', specs: [{ name: 'a', issue: 10 }, { name: 'b', issue: 20 }] }] };
const FACTS = { 10: { state: 'OPEN', total: 3, closed: 1, direction: false }, 20: { state: 'OPEN', total: 0, closed: 0, direction: false } };
const PARENTS = { 11: 10, 714: 713, 713: null, 801: null };
const PR_FILES = {
  1: ['scripts/hooks/skill-flow/progress-checks.mjs', 'docs/agents/pm-dashboard.md'],
  2: ['docs/deployment.md'],
  3: ['src/app/page.tsx', '.github/workflows/skill-flow-check.yml'],
  4: ['docs/agents/feature-list.json'],
};
const deps = (over = {}) => ({
  readList: () => LIST,
  fetchFacts: async () => FACTS,
  fetchParents: async (numbers) => Object.fromEntries(numbers.map((n) => [n, PARENTS[n] ?? null])),
  fetchPrFiles: async (n) => PR_FILES[n] ?? null,
  ...over,
});
const s201 = (over) => createProgressCheck(deps(over));
const REGISTRY = [
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 專案進度，含「做到哪」 | 票 | 票的狀態一改 | 對不上 | Sheets | `docs/agents/pm-dashboard.md` |',
  '',
].join('\n');
const s106 = (over) => createProofChecks({ readRegistry: () => REGISTRY, fetchComments: async () => [], progress: deps(over) }).s106;

/** 進度表過期（寫過舊的摘要值），跑一次結束回合。回傳 { block, message, reason }。 */
async function run(acts, { check = s201, over } = {}) {
  const { dir, env } = setup();
  recordWrite(dir, 'old-digest');
  for (const [kind, extra] of acts) activity(dir, kind, extra);
  const r = await runStopChecks(stop(), MAP, [check(over)], { env });
  return { block: r.block, message: r.message, reason: lastDecision(dir).reason };
}

// ---------- 只改工作環境：不擋 ----------
test('#720 驗收：關非規格票的子票（#714，上層 #713 不在功能清單），進度表過期也不擋', async () => {
  const r = await run([['issue-close', { issue: 714 }]]);
  assert.equal(r.block, false);
  assert.equal(r.reason, 'no-product-trigger');
});
test('#720：#714 的情形完整走一次：定案留言、關票、合併只改工作習慣環境的 PR，都不擋', async () => {
  const r = await run([['decision-comment', { issue: 714 }], ['issue-close', { issue: 714 }], ['pr-merge', { pr: 1 }]]);
  assert.equal(r.block, false);
});
test('#720：開沒有上層票的票，不擋', async () => {
  assert.equal((await run([['issue-create', { issue: 801 }]])).block, false);
});
test('#720：定案留言在非規格票，不擋', async () => {
  assert.equal((await run([['decision-comment', { issue: 713 }]])).block, false);
});
test('#720：合併只改工作習慣環境的 PR，不擋；只改文件的 PR，不擋', async () => {
  assert.equal((await run([['pr-merge', { pr: 1 }]])).block, false);
  assert.equal((await run([['pr-merge', { pr: 2 }]])).block, false);
});
test('#720：合併只改功能清單的 PR，分類和 CI 相同（工作習慣環境），不擋', async () => {
  assert.equal((await run([['pr-merge', { pr: 4 }]])).block, false);
});
test('#720：工人回報完成，派工的票不是產品相關，不擋', async () => {
  assert.equal((await run([['worker-dispatch', { issue: 714 }], ['worker-done', {}]])).block, false);
});

// ---------- 改到產品：照舊檢查 ----------
test('#720：關規格票的直接子票，進度表過期，擋下，訊息寫出是哪一個觸發', async () => {
  const r = await run([['issue-close', { issue: 11 }]]);
  assert.equal(r.block, true);
  assert.match(r.message, /關票 #11/);
});
test('#720：關規格票本身，擋下', async () => {
  assert.equal((await run([['issue-close', { issue: 20 }]])).block, true);
});
test('#720：開規格票的子票，擋下', async () => {
  const r = await run([['issue-create', { issue: 801 }], ['issue-create', { issue: 11 }]]);
  assert.equal(r.block, true);
  assert.match(r.message, /開票 #11/);
});
test('#720：定案留言在規格票的子票，擋下', async () => {
  assert.equal((await run([['decision-comment', { issue: 11 }]])).block, true);
});
test('#720：合併改到後台程式的 PR，擋下，訊息寫出 PR 號', async () => {
  const r = await run([['pr-merge', { pr: 3 }]]);
  assert.equal(r.block, true);
  assert.match(r.message, /合併 PR 3/);
});
test('#720：工人回報完成，派工的票是規格票的子票，擋下', async () => {
  assert.equal((await run([['worker-dispatch', { issue: 714 }], ['worker-dispatch', { issue: 11 }], ['worker-done', {}]])).block, true);
});
test('#720：一個產品相關的觸發加上工作環境的觸發，擋下', async () => {
  assert.equal((await run([['issue-close', { issue: 714 }], ['pr-merge', { pr: 1 }], ['issue-close', { issue: 11 }]])).block, true);
});
test('#720：進度表沒有過期時，產品相關的觸發也不擋', async () => {
  const { dir, env } = setup();
  recordWrite(dir, digestPayload(buildPayload(computeSheetRows(LIST, FACTS, 'd'))));
  activity(dir, 'issue-close', { issue: 11 });
  const r = await runStopChecks(stop(), MAP, [s201()], { env });
  assert.equal(r.block, false);
  assert.equal(lastDecision(dir).reason, 'digest-match');
});

// ---------- 判斷不了：當成產品相關 ----------
test('#720：取不到票號或 PR 號時，當成產品相關，照樣檢查', async () => {
  for (const kind of ['issue-create', 'issue-close', 'decision-comment', 'pr-merge']) {
    assert.equal((await run([[kind, {}]])).block, true, kind);
  }
});
test('#720：工人回報完成，這個對話沒有派工紀錄，照樣檢查', async () => {
  assert.equal((await run([['worker-done', {}]])).block, true);
});
test('#720：工人回報完成，之前的派工都沒有票號（查詢或審查），不擋', async () => {
  assert.equal((await run([['worker-dispatch', {}], ['worker-done', {}]])).block, false);
});
test('#720：工人回報完成，只有沒票號的派工加上規格子票的派工，擋下', async () => {
  assert.equal((await run([['worker-dispatch', {}], ['worker-dispatch', { issue: 11 }], ['worker-done', {}]])).block, true);
});
test('#720：查 PR 的檔取不到結果（被截斷或格式不對），照樣檢查', async () => {
  assert.equal((await run([['pr-merge', { pr: 99 }]])).block, true);
});
test('#720：連不上 GitHub 時放行並留紀錄 github-unavailable', async () => {
  const unavailable = async () => {
    throw new GithubUnavailable();
  };
  assert.equal((await run([['issue-close', { issue: 714 }]], { over: { fetchParents: unavailable } })).reason, 'github-unavailable');
  assert.equal((await run([['pr-merge', { pr: 1 }]], { over: { fetchPrFiles: unavailable } })).reason, 'github-unavailable');
});
test('#720：沒有任何觸發時不查 GitHub', async () => {
  let called = false;
  const spy = async () => {
    called = true;
    return {};
  };
  const r = await run([['user-reply', {}]], { over: { fetchParents: spy, fetchPrFiles: spy } });
  assert.equal(r.reason, 'no-trigger');
  assert.equal(called, false);
});

// ---------- S1-06 的專案進度列用同一個判斷 ----------
test('#720 S1-06 專案進度列：只改工作環境不擋，關規格票的子票擋下', async () => {
  assert.equal((await run([['issue-close', { issue: 714 }]], { check: s106 })).block, false);
  const r = await run([['issue-close', { issue: 11 }]], { check: s106 });
  assert.equal(r.block, true);
  assert.match(r.message, /S1-06，專案進度/);
});

// ---------- 活動紀錄記下票號與 PR 號 ----------
const bash = (command, stdout = '') => ({ hook_event_name: 'PostToolUse', tool_name: 'Bash', tool_input: { command }, tool_response: { stdout }, cwd: '/repo' });
test('#720 紀錄：開票記下新票的票號，取自工具輸出的網址', () => {
  const got = extractProofActivities(bash('gh issue create --title t --body b', 'https://github.com/champagne5722/rent-poc/issues/801\n'), REAL_MAP);
  assert.deepEqual(got, [{ kind: 'issue-create', issue: 801 }]);
});
test('#720 紀錄：開票的工具輸出沒有網址時，不記票號', () => {
  assert.deepEqual(extractProofActivities(bash('gh issue create --title t --body b'), REAL_MAP), [{ kind: 'issue-create' }]);
});
test('#720 紀錄：合併 PR 記下 PR 號；指令沒有 PR 號時不記', () => {
  assert.deepEqual(extractProofActivities(bash('gh pr merge 718 --merge'), REAL_MAP), [{ kind: 'pr-merge', pr: 718 }]);
  assert.deepEqual(extractProofActivities(bash('gh pr merge https://github.com/champagne5722/rent-poc/pull/719 --merge'), REAL_MAP), [{ kind: 'pr-merge', pr: 719 }]);
  assert.deepEqual(extractProofActivities(bash('gh pr merge --merge'), REAL_MAP), [{ kind: 'pr-merge' }]);
});
test('#720 紀錄：派工記下派工單的票號，不限 diagram-design', () => {
  const prompt = 'skill：implement\nSKILL.md：~/.claude/plugins/x/implement/SKILL.md\n票號：#11\n完成條件：測試通過';
  const got = extractProofActivities({ tool_name: 'Agent', tool_input: { prompt } }, REAL_MAP);
  assert.deepEqual(got, [{ kind: 'worker-dispatch', issue: 11 }]);
});
