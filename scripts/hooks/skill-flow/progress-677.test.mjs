// #677 的測試：S2-01 專案進度由程式從票算出，以及「最近一次寫入的摘要值等於現算值」的檢查。
// 接縫：算列的指令（computeSheetRows、buildPayload、digestPayload）與結束回合的入口 runStopChecks。
// 功能清單與票的資料一律注入假的，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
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
import { buildPayload, compareProgress, computeSheetRows, digestPayload, parseFeatureList, readLastWrite, recordWrite, specProgress } from './progress-sheet.mjs';
import { createProgressCheck } from './progress-checks.mjs';
import { runStopChecks } from './stop-lib.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapWith = (status, s106 = 'block') => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-01': { status }, 'S1-06': { status: s106 } } });
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-677-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const SID = 's677';
const stop = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stop()), kind, ...extra });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

// 假的功能清單：每個功能一個規格，涵蓋五條規則
const F = (id, specs, extra = {}) => ({ id, goal: '目標', name: `功能${id}`, phase: 'Phase 1', note: '備註', specs, ...extra });
const S = (issue, extra = {}) => ({ name: `規格${issue}`, issue, ...extra });
const LIST = { features: [F('F1', [S(1), S(2)]), F('F2', [S(3)]), F('F3', [S(4), S(5)]), F('F4', [S(6)]), F('F5', [S(7)], { deferred: true }), F('F6', [])] };
const FACTS = {
  1: { state: 'CLOSED', total: 2, closed: 2, direction: false },
  2: { state: 'CLOSED', total: 0, closed: 0, direction: false },
  3: { state: 'OPEN', total: 5, closed: 2, direction: false },
  4: { state: 'OPEN', total: 3, closed: 0, direction: false },
  5: { state: 'OPEN', total: 0, closed: 0, direction: false },
  6: { state: 'OPEN', total: 0, closed: 0, direction: true },
  7: { state: 'OPEN', total: 4, closed: 4, direction: false },
};
const statusOf = (rows, id) => rows.features.find((r) => r[0] === id)[4];

// ---------- 算出每一列 ----------
test('規格的進度：已完成、實作中、已拆票、規格中、方向已定各一個案例（進度表說明文件的定義）', () => {
  assert.equal(specProgress(FACTS[1], S(1)), '已完成');
  assert.equal(specProgress({ state: 'CLOSED', total: 0, closed: 0, direction: false }, S(2)), '已完成');
  assert.equal(specProgress({ state: 'CLOSED', total: 3, closed: 2, direction: false }, S(1)), '實作中', '規則 1：規格關了但子票沒全關，不算已完成');
  assert.equal(specProgress(FACTS[3], S(3)), '實作中');
  assert.equal(specProgress(FACTS[4], S(4)), '已拆票');
  assert.equal(specProgress(FACTS[5], S(5)), '規格中');
  assert.equal(specProgress(FACTS[6], S(6)), '方向已定');
  assert.equal(specProgress(undefined, { name: 'x', issue: null, legacyProgress: '已完成' }), '已完成', '規則 2：沒有 GitHub 票的列照清單寫的');
});

test('功能的狀態五條規則：全部已完成是 Done', () => {
  const rows = computeSheetRows({ features: [F('F1', [S(1), S(2)])] }, FACTS, '2026-12-06');
  assert.equal(statusOf(rows, 'F1'), 'Done');
});
test('功能的狀態五條規則：有一份實作中是 In progress', () => {
  assert.equal(statusOf(computeSheetRows({ features: [F('F2', [S(3)])] }, FACTS, 'd'), 'F2'), 'In progress');
});
test('功能的狀態五條規則：有的已完成、其餘還沒完成也是 In progress', () => {
  const list = { features: [F('F1', [S(1), S(4)])] };
  assert.equal(statusOf(computeSheetRows(list, FACTS, 'd'), 'F1'), 'In progress');
});
test('功能的狀態五條規則：全部在規格中或已拆票是 To do', () => {
  assert.equal(statusOf(computeSheetRows({ features: [F('F3', [S(4), S(5)])] }, FACTS, 'd'), 'F3'), 'To do');
});
test('功能的狀態五條規則：只有方向已定或沒有規格是 Backlog', () => {
  const rows = computeSheetRows(LIST, FACTS, 'd');
  assert.equal(statusOf(rows, 'F4'), 'Backlog');
  assert.equal(statusOf(rows, 'F6'), 'Backlog');
});
test('功能的狀態五條規則：暫緩的功能固定是 Backlog，不依規格的進度算', () => {
  assert.equal(statusOf(computeSheetRows(LIST, FACTS, 'd'), 'F5'), 'Backlog');
});

test('「功能」分頁的列：編號、目標、功能、階段、狀態、備註、最後更新日', () => {
  const rows = computeSheetRows({ features: [F('F2', [S(3)])] }, FACTS, '2026-12-06');
  assert.deepEqual(rows.features[0], ['F2', '目標', '功能F2', 'Phase 1', 'In progress', '備註', '2026-12-06']);
});
test('「規格」分頁的列：功能編號、名稱、連結、子票已關、子票總數、進度、旗標', () => {
  const rows = computeSheetRows({ features: [F('F2', [S(3, { flag: '共用規格' })]), F('F1', [{ name: '舊', issue: null, legacyProgress: '已完成' }])] }, FACTS, 'd');
  assert.deepEqual(rows.specs[0], ['F2', '規格3', 'https://github.com/champagne5722/rent-poc/issues/3', 2, 5, '實作中', '共用規格']);
  assert.deepEqual(rows.specs[1], ['F1', '舊', null, null, null, '已完成', null]);
});
test('功能清單的格式錯誤時丟錯：沒有 GitHub 票又沒寫 legacyProgress', () => {
  assert.throws(() => parseFeatureList(JSON.stringify({ features: [F('F1', [{ name: 'x', issue: null }])] })), /legacyProgress/);
});
test('這個 repo 的功能清單：19 個功能、26 個規格列，格式正確，沒有網址與 email', () => {
  const text = fs.readFileSync(path.join(here, '../../../docs/agents/feature-list.json'), 'utf8');
  const list = parseFeatureList(text);
  assert.equal(list.features.length, 19);
  assert.equal(list.features.flatMap((f) => f.specs).length, 26);
  assert.doesNotMatch(text, /https?:\/\/|@[a-z0-9-]+\./i);
});

// ---------- payload 的格式（Claude Sheets 的 applyEdits） ----------
test('payload：只有 kind、base、edits 三個鍵；每個 edit 是 writeCells，鍵是 kind、sheet、topLeft、rows，每列一樣長', () => {
  const p = buildPayload(computeSheetRows(LIST, FACTS, '2026-12-06'));
  assert.deepEqual(Object.keys(p).sort(), ['base', 'edits', 'kind']);
  assert.equal(p.kind, 'applyEdits');
  assert.deepEqual(p.edits.map((e) => [e.kind, e.sheet, e.topLeft]), [['writeCells', '功能', 'A2'], ['writeCells', '規格', 'A2']]);
  for (const e of p.edits) {
    assert.deepEqual(Object.keys(e).sort(), ['kind', 'rows', 'sheet', 'topLeft']);
    assert.ok(e.rows.every((r) => r.length === 7), 'A 到 G 共 7 欄，H 欄不寫');
  }
  assert.equal(p.edits[0].rows[0][6], '2026-12-06', '日期是字串');
});
test('payload：列數比上次少時，多出的舊列用 null 清掉', () => {
  const p = buildPayload(computeSheetRows({ features: [F('F1', [S(1)])] }, FACTS, 'd'));
  assert.equal(p.edits[0].rows.length, 60);
  assert.deepEqual(p.edits[0].rows[59], Array(7).fill(null));
  assert.deepEqual(p.edits[1].rows[5], Array(7).fill(null));
});

// ---------- 摘要值 ----------
test('摘要值：不含 base 與日期，內容一改就變', () => {
  const rows = computeSheetRows(LIST, FACTS, '2026-12-06');
  const a = digestPayload(buildPayload(rows));
  const p2 = { ...buildPayload(computeSheetRows(LIST, FACTS, '2027-01-01')), base: 99 };
  assert.equal(digestPayload(p2), a);
  assert.match(a, /^[0-9a-f]{64}$/);
  const changed = { ...FACTS, 3: { state: 'OPEN', total: 5, closed: 3, direction: false } };
  assert.notEqual(digestPayload(buildPayload(computeSheetRows(LIST, changed, 'd'))), a);
});

// ---------- 寫入紀錄 ----------
test('寫試算表的 update（kind 是 applyEdits）記一筆 progress-write，帶摘要值；其他 update 不記', () => {
  const payload = buildPayload(computeSheetRows(LIST, FACTS, '2026-12-06'));
  const tool = 'mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__update';
  const got = extractProofActivities({ tool_name: tool, tool_input: { payload } }, REAL_MAP);
  assert.deepEqual(
    got.filter((a) => a.kind === 'progress-write'),
    [{ kind: 'progress-write', digest: digestPayload(payload) }],
  );
  assert.deepEqual(extractProofActivities({ tool_name: tool, tool_input: { payload: { ops: [] } } }, REAL_MAP).filter((a) => a.kind === 'progress-write'), []);
});
test('寫入紀錄：recordWrite 記摘要值與時間，readLastWrite 讀最近一筆', () => {
  const { dir } = setup();
  assert.equal(readLastWrite(dir), null);
  recordWrite(dir, 'aaa');
  recordWrite(dir, 'bbb');
  const last = readLastWrite(dir);
  assert.equal(last.digest, 'bbb');
  assert.match(last.ts, /^\d{4}-\d\d-\d\dT/);
});

// ---------- 檢查 ----------
const factsFetcher = (facts = FACTS) => async () => facts;
const makeCheck = (over = {}) => createProgressCheck({ readList: () => LIST, fetchFacts: factsFetcher(), ...over });
const currentDigest = () => digestPayload(buildPayload(computeSheetRows(LIST, FACTS, 'd')));

test('S2-01（#677 驗收）：主控關票後，進度表的摘要值沒有更新，結束回合擋下', async () => {
  const { dir, env } = setup();
  recordWrite(dir, 'old-digest');
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('block'), [makeCheck()], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /S2-01/);
  assert.match(r.message, /progress-sheet\.mjs/);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'stale');
});
test('S2-01：關票後從來沒寫過進度表，擋下，原因代號 no-write', async () => {
  const { dir, env } = setup();
  activity(dir, 'pr-merge');
  const r = await runStopChecks(stop(), mapWith('block'), [makeCheck()], { env });
  assert.equal(r.block, true);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-write');
});
test('S2-01：照規則做，寫入的摘要值等於現算的值，放行', async () => {
  const { dir, env } = setup();
  recordWrite(dir, currentDigest());
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('block'), [makeCheck()], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'digest-match');
});
test('S2-01：這個回合沒有五種觸發之一，不查，放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'user-reply');
  const r = await runStopChecks(stop(), mapWith('block'), [makeCheck()], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'no-trigger');
});
test('S2-01：五種觸發每一種都會查', async () => {
  for (const kind of ['issue-create', 'issue-close', 'decision-comment', 'pr-merge', 'worker-done']) {
    const { dir, env } = setup();
    activity(dir, kind);
    const r = await runStopChecks(stop(), mapWith('block'), [makeCheck()], { env });
    assert.equal(r.block, true, kind);
  }
});
test('S2-01：查不到 GitHub 時放行並留紀錄 github-unavailable', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 3 });
  const check = makeCheck({
    fetchFacts: async () => {
      throw new GithubUnavailable();
    },
  });
  const r = await runStopChecks(stop(), mapWith('block'), [check], { env });
  assert.equal(r.block, false);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'github-unavailable');
});
test('S2-01：狀態是 log-only 時只記錄，不擋下', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('log-only'), [makeCheck()], { env });
  assert.equal(r.block, false);
  const d = readJsonl(decisionLogPath(dir, SID))[0];
  assert.equal(d.action, 'warn');
  assert.equal(d.reason, 'no-write');
});

// ---------- S1-06 專案進度列 ----------
const REGISTRY = [
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 專案進度，含「做到哪」 | 票 | 票的狀態一改 | 對不上 | Sheets | `docs/agents/pm-dashboard.md` |',
  '',
].join('\n');
const s106 = () => createProofChecks({ readRegistry: () => REGISTRY, fetchComments: async () => [], progress: { readList: () => LIST, fetchFacts: factsFetcher() } }).s106;

test('S1-06 專案進度列：S2-01 是 block、摘要值過期，結束回合擋下', async () => {
  const { dir, env } = setup();
  recordWrite(dir, 'old');
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('block'), [s106()], { env });
  assert.equal(r.block, true);
  assert.match(r.message, /專案進度/);
});
test('S1-06 專案進度列：S2-01 還是 log-only 時，這一列不擋', async () => {
  const { dir, env } = setup();
  recordWrite(dir, 'old');
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('log-only'), [s106()], { env });
  assert.equal(r.block, false);
});
test('S1-06 專案進度列：摘要值相符，放行', async () => {
  const { dir, env } = setup();
  recordWrite(dir, currentDigest());
  activity(dir, 'issue-close', { issue: 3 });
  const r = await runStopChecks(stop(), mapWith('block'), [s106()], { env });
  assert.equal(r.block, false);
});

// ---------- 對話開始時的比對 ----------
test('對話開始的比對：沒寫過、過期、相符、查不到各一個結果', async () => {
  const { dir } = setup();
  const deps = { readList: () => LIST, fetchFacts: factsFetcher(), logDir: dir };
  assert.equal((await compareProgress(deps)).state, 'no-write');
  recordWrite(dir, 'old');
  assert.equal((await compareProgress(deps)).state, 'stale');
  recordWrite(dir, currentDigest());
  assert.equal((await compareProgress(deps)).state, 'ok');
  const bad = { ...deps, fetchFacts: async () => { throw new GithubUnavailable(); } };
  assert.equal((await compareProgress(bad)).state, 'unavailable');
});

// ---------- 對照表與說明文件 ----------
test('對照表：S2-01 登記為 block；輸出工具表有 Claude Docs 的 update；progressTools 保留', () => {
  assert.equal(REAL_MAP.checks['S2-01'].status, 'block');
  const row = REAL_MAP.outputTools.tools.find((t) => new RegExp(t.match).test('mcp__1a59c906-04da-521d-bda7-7f71b9f9e01c__update'));
  assert.equal(row.rule, 'record');
  assert.ok(REAL_MAP.stopChecks.progressTools.some((p) => /update\|batch/.test(p)));
});
test('說明文件：README 檢查表有 S2-01，進度表說明文件改成執行指令並寫明限制', () => {
  const readme = fs.readFileSync(path.join(here, 'README.md'), 'utf8');
  assert.match(readme, /\| S2-01（#677/);
  const pm = fs.readFileSync(path.join(here, '../../../docs/agents/pm-dashboard.md'), 'utf8');
  assert.match(pm, /progress-sheet\.mjs/);
  assert.match(pm, /直接在試算表上改/);
});

test('對話開始：進度表過期時，警告放進開場內容；對得上或查不到時不警告', async () => {
  const { progressWarning } = await import('./session-start-check.mjs');
  const { dir, env } = setup();
  const deps = { readList: () => LIST, fetchFacts: factsFetcher() };
  assert.match(await progressWarning(env, stop(), deps), /\[skill-flow 警告\] 專案進度和票對不上/);
  recordWrite(dir, 'old');
  assert.match(await progressWarning(env, stop(), deps), /過期/);
  recordWrite(dir, currentDigest());
  assert.equal(await progressWarning(env, stop(), deps), null);
  const bad = {
    ...deps,
    fetchFacts: async () => {
      throw new GithubUnavailable();
    },
  };
  assert.equal(await progressWarning(env, stop(), bad), null);
});

test('固定名稱的 Claude Docs 連接器（mcp__Claude_Docs__update）寫進度表也記 progress-write', () => {
  const payload = buildPayload(computeSheetRows(LIST, FACTS, '2026-12-06'));
  const tool = 'mcp__Claude_Docs__update';
  const got = extractProofActivities({ tool_name: tool, tool_input: { payload } }, REAL_MAP);
  assert.deepEqual(
    got.filter((a) => a.kind === 'progress-write'),
    [{ kind: 'progress-write', digest: digestPayload(payload) }],
  );
});
