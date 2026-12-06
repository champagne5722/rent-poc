// #679 的測試：S2-03 Done 的功能必須在 demo 上。
// 接縫：結束回合的入口 runStopChecks（S2-03 自己的檢查，與 S1-06「產品 demo」列），以及進度表指令的 demoLine。
// GitHub 的資料（Done 的功能、合併提交、demo 分支、部署結果）一律注入假的，不連線。紀錄寫進暫存目錄。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { GithubUnavailable } from './check-lib.mjs';
import { createDemoCheck, judgeDemo } from './demo-checks.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { demoLine } from './progress-sheet.mjs';
import { createProofChecks } from './proof-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';
import { createStopChecks } from './stop-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapWith = (status, s106 = 'block') => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-03': { status }, 'S1-06': { status: s106 }, 'S2-01': { status: 'log-only' } } });
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-679-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const SID = 's679';
const stop = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const activity = (dir, kind) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// 假資料：功能 F1 的規格票 #10 已關而且子票全關（Done），F2 還在做
const F = (id, specs) => ({ id, goal: '目標', name: `功能${id}`, phase: 'Phase 1', note: '備註', specs });
const LIST = { features: [F('F1', [{ name: '規格10', issue: 10 }]), F('F2', [{ name: '規格20', issue: 20 }])] };
const FACTS = { 10: { state: 'CLOSED', total: 2, closed: 2, direction: false }, 20: { state: 'OPEN', total: 3, closed: 1, direction: false } };
const MERGE = 'a1b2c3d4e5f60718293a4b5c6d7e8f9012345678';
const demoDeps = ({ inDemo = true, deploy = { status: 'completed', conclusion: 'success' }, merge = { 10: [MERGE] }, over = {} } = {}) => ({
  readList: () => LIST,
  fetchFacts: async () => FACTS,
  fetchMergeCommits: async () => merge,
  fetchInDemo: async (shas) => Object.fromEntries(shas.map((s) => [s, inDemo])),
  fetchDeploy: async () => deploy,
  ...over,
});
const check = (deps) => createDemoCheck(deps);

// ---------- 會被擋下的案例（出處：票 #679 驗收條件「Done 的功能的合併提交不在 demo 的分支裡」） ----------
test('S2-03（#679 驗收）：進度表有功能是 Done，它的合併提交不在 demo 分支，結束回合擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ inDemo: false }))], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S2-03/);
  assert.match(r.message, /F1/);
  assert.match(r.message, /#10/);
  assert.match(r.message, /a1b2c3d4/);
  assert.match(r.message, /git push origin dev:demo/, '訊息寫出怎麼補');
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'not-in-demo');
});
test('S2-03（#679 驗收，條件二）：合併提交在 demo 分支，但最近一次部署失敗，擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ deploy: { status: 'completed', conclusion: 'failure' } }))], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /部署沒有成功/);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'deploy-failed');
});
test('S2-03：部署還在執行，擋下，原因代號 deploy-running', () => {
  const v = judgeDemo({ features: [{ id: 'F1', name: 'x', specs: [10] }], mergeCommits: { 10: [MERGE] }, inDemo: { [MERGE]: true }, deploy: { status: 'in_progress', conclusion: '' } });
  assert.equal(v.violation, true);
  assert.equal(v.reason, 'deploy-running');
});
test('S2-03：Done 的功能的規格票沒有已合併的 PR，條件一無法判斷，放行並留原因代號 no-merge-commit', async () => {
  const j = judgeDemo({ features: [{ id: 'F1', name: 'x', specs: [10] }], mergeCommits: { 10: [] }, inDemo: {}, deploy: { status: 'completed', conclusion: 'failure' } });
  assert.equal(j.violation, false);
  assert.equal(j.reason, 'no-merge-commit');
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ merge: { 10: [] }, inDemo: false }))], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-merge-commit');
});
test('S2-03：一張票沒有合併提交，另一張不在 demo，仍擋下 not-in-demo', () => {
  const v = judgeDemo({ features: [{ id: 'F1', name: 'x', specs: [10, 11] }], mergeCommits: { 10: [], 11: [MERGE] }, inDemo: { [MERGE]: false }, deploy: { status: 'completed', conclusion: 'success' } });
  assert.equal(v.violation, true);
  assert.equal(v.reason, 'not-in-demo');
});

// ---------- 照規則做而放行的案例 ----------
test('S2-03（#679 驗收）：照規則做，合併提交在 demo 而且部署成功，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps())], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'demo-ok');
});
test('S2-03：這個回合沒有寫過進度表，不查，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'user-reply');
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ inDemo: false }))], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-progress-write');
});
test('S2-03：沒有任何功能是 Done，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const facts = { ...FACTS, 10: { state: 'OPEN', total: 2, closed: 1, direction: false } };
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ inDemo: false, over: { fetchFacts: async () => facts } }))], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-done-feature');
});

// ---------- 查不到、狀態 ----------
test('S2-03：查不到 GitHub 時放行並留紀錄 github-unavailable', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const over = {
    fetchInDemo: async () => {
      throw new GithubUnavailable();
    },
  };
  const r = await runStopChecks(stop(), mapWith('block'), [check(demoDeps({ over }))], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'github-unavailable');
});
test('S2-03：狀態是 log-only 時只記錄，不擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('log-only'), [check(demoDeps({ inDemo: false }))], { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID))[0];
  assert.equal(d.action, 'warn');
  assert.equal(d.reason, 'not-in-demo');
});
test('S2-03：對照表登記的狀態是 block（試跑 40693 筆，擋下 0 筆；使用者 2026-12-06 在 #679 決定改成擋下）', () => {
  assert.equal(REAL_MAP.checks['S2-03'].status, 'block');
});
test('S2-03：結束回合的檢查清單有 S2-03', () => {
  assert.ok(createStopChecks().some((c) => c.id === 'S2-03'));
});

// ---------- S1-06「產品 demo」列 ----------
const REGISTRY = [
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 產品 demo | 程式碼 | 儀表板上一項功能變成 Done 時 | Done 的功能在 demo 上看不到 | Cloud Run | `docs/deployment.md` |',
  '',
].join('\n');
const s106 = (deps) => createProofChecks({ readRegistry: () => REGISTRY, fetchComments: async () => [], demo: deps }).s106;

test('S1-06 產品 demo 列：S2-03 是 block，Done 的功能不在 demo，結束回合擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [s106(demoDeps({ inDemo: false }))], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S1-06/);
  assert.match(r.message, /產品 demo/);
  assert.match(r.message, /dev:demo/);
});
test('S1-06 產品 demo 列：S2-03 是 block，照規則做放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('block'), [s106(demoDeps())], { env });
  assert.equal(r.block, false);
});
test('S1-06 產品 demo 列：S2-03 還是 log-only 時這一列不擋', async () => {
  const { dir, env } = setup();
  activity(dir, 'progress-write');
  const r = await runStopChecks(stop(), mapWith('log-only'), [s106(demoDeps({ inDemo: false }))], { env });
  assert.equal(r.block, false);
});

// ---------- 進度表說明文件的「示範站停在哪個版本」 ----------
test('進度表指令算出「示範站停在 … 的版本」，時間換成台北時間', () => {
  assert.equal(demoLine('2026-12-03T07:22:14Z'), '示範站停在 2026-12-03 15:22 的版本');
  assert.equal(demoLine('2026-12-03T20:00:00Z'), '示範站停在 2026-12-04 04:00 的版本');
  assert.throws(() => demoLine('不是時間'), /格式錯誤/);
});
test('進度表說明文件的步驟改用 --demo-line，不再手查 git log', () => {
  const doc = fs.readFileSync(path.join(here, '../../../docs/agents/pm-dashboard.md'), 'utf8');
  assert.match(doc, /progress-sheet\.mjs --demo-line/);
  assert.doesNotMatch(doc, /git log -1 --format=%cI origin\/demo/);
});
