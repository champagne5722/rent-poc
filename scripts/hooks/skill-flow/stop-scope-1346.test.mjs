// #1346 的測試：結束回合與關票前的「高層設計圖」只查這個對話動過的列，查 GitHub 有整次執行的時間總額。
// 接縫：S1-06 的入口 createProofChecks、批次查留言的 createCommentStore 與 ghFetchCommentsMany、查 GitHub 的 gh-lib、
// 提交圖冊目錄（S1-10）與發佈頁面（S1-09、S2-02）的入口、runCheck 的判斷紀錄與統計指令。
// GitHub 一律注入假的查詢並計數，不連線。時間總額的案例用放在暫存資料夾的假 gh 腳本（只靠 PATH，不依賴這台電腦的 gh）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createAtlasChecks, ghFetchCommentsMany } from './atlas-checks.mjs';
import { DIGEST_FILE, atlasDigest } from './atlas-digest.mjs';
import { createAtlasFreshCheck, createAtlasPublishCheck } from './atlas-fresh-checks.mjs';
import { createDiagramSourceCheck } from './diagram-source-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { createCommentStore } from './comment-store.mjs';
import { computeStats, formatStats } from './gate-stats.mjs';
import { GITHUB_BUDGET_GATE_MS, GITHUB_BUDGET_STOP_MS, ghText, githubBudgetMs, withGithubBudget } from './gh-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createProofChecks } from './proof-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapBlock = { ...REAL_MAP, atlasLegacy: { ids: [] }, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'block' }, 'S2-01': { status: 'log-only' }, 'S2-03': { status: 'log-only' }, 'S2-02': { status: 'log-only' } } };
const mapFresh = { ...mapBlock, checks: { ...mapBlock.checks, 'S2-02': { status: 'block' } } };

const SID = 's1346';
const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const stopEv = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const activity = (dir, kind, extra = {}) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind, ...extra });
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);

const REGISTRY = [
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 高層設計圖 | 決策紀錄 | 決定一改 | 比決定舊 | 設計圖冊 | `docs/design-atlas/README.md` |',
  '',
].join('\n');
const ROW = (id, basis, source = `docs/x/${id}`) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 | \`${source}\` | ${basis} |`;
const README = (rows, log = []) =>
  ['# 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, '', '## 更新紀錄', '', ...log, ''].join('\n');
const PAGE = (ids) => `<p>需求（${ids.length} 張）</p>${ids.map((i) => `<span>${i}</span>`).join('')}`;
const ANSWER_ATLAS = [{ body: '【定案】照建議。\n圖的答案：畫，放圖冊。使用者原話：「畫，放圖冊」', createdAt: '2026-12-01T00:00:00Z' }];
const NO_ANSWER = [{ body: '【定案】照建議。\n圖的答案：不畫。主控定案：「純文字流程」。影響商業走向：否', createdAt: '2026-12-01T00:00:00Z' }];

const ROWS = [ROW('D-01', '#101'), ROW('D-02', '#102'), ROW('D-03', '#103、ADR-0112'), ROW('D-04', '#104')];
const ATLAS_TEXT = README(ROWS);
const PAGE_ALL = PAGE(['D-01', 'D-02', 'D-03', 'D-04']);

// 回傳 { s106, calls }：calls.single 是單張查詢的票號，calls.many 是批次查詢的票號清單。
const make = ({ comments = {}, fresh = {}, atlas = ATLAS_TEXT, withMany = false, folder = null, adrs = {} } = {}) => {
  const calls = { single: [], many: [] };
  const fetchComments = (n) => {
    calls.single.push(n);
    if (!(n in comments)) throw new GithubUnavailable('沒有假資料');
    return comments[n];
  };
  const fetchMany = async (numbers) => {
    calls.many.push([...numbers]);
    return new Map(numbers.map((n) => [n, comments[n] ?? []]));
  };
  const s106 = createProofChecks({
    readRegistry: () => REGISTRY,
    fetchComments,
    ...(withMany ? { fetchManyComments: fetchMany } : {}),
    readAtlas: () => atlas,
    fresh: { readReadme: () => atlas, readPage: () => PAGE_ALL, diagramTime: () => null, adrTime: (_c, n) => adrs[n] ?? null, folderTime: () => folder, ...fresh },
  }).s106;
  return { s106, calls };
};
const total = (calls) => calls.single.length + calls.many.reduce((a, b) => a + b.length, 0);

// ---------- 範圍：只查相關的列 ----------
// 發佈知識庫之前另查的兩件事（#1688）：成品是用目前的圖冊建的、圖冊和 dev 一致。這裡都通過
const PUBLISHABLE = { matchesDev: () => true, builtDigest: () => 'same', sourceDigest: () => 'same' };

test('#1346：這個對話沒有關票、沒有送定案留言時，不呼叫 gh，原因代號照常記錄為 all-rows-ok', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done');
  activity(dir, 'progress-update');
  const { s106, calls } = make({ comments: {} });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'all-rows-ok');
  assert.equal(total(calls), 0);
  assert.equal(readJsonl(decisionLogPath(dir, SID))[0].reason, 'all-rows-ok');
});

test('#1346：關過 #102，只查依據含 #102 的列；#102 沒有「畫，放圖冊」的答案時擋下，其他列的票一張都不查', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 102 });
  const { s106, calls } = make({ comments: { 102: NO_ANSWER } });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-atlas-answer');
  assert.match(r.message, /D-02/);
  assert.doesNotMatch(r.message, /D-01|D-04/);
  assert.deepEqual([...new Set([...calls.single, ...calls.many.flat()])].sort(), [102]);
});

test('#1346：送過 #104 的定案留言，查依據含 #104 的列；有答案時放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 104 });
  const { s106, calls } = make({ comments: { 104: ANSWER_ATLAS } });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.deepEqual([...new Set([...calls.single, ...calls.many.flat()])], [104]);
});

test('#1346：同一張票在一次執行裡最多查 1 次（S1-09、S1-10 與 S2-02 共用）', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 101 });
  activity(dir, 'decision-comment', { issue: 101 });
  activity(dir, 'decision-comment', { issue: 103 });
  const { s106, calls } = make({ comments: { 101: ANSWER_ATLAS, 103: ANSWER_ATLAS }, fresh: { diagramTime: () => 1, ticketTime: undefined } });
  const r = await runCheck(s106, stopEv(), mapFresh, { env });
  assert.notEqual(r.reason, 'github-unavailable');
  const all = [...calls.single, ...calls.many.flat()];
  assert.equal(all.length, new Set(all).size, `有票查了不只一次：${all}`);
  assert.deepEqual([...new Set(all)].sort(), [101, 103]);
});

test('#1346：多張票的留言用一次批次查詢，同一次執行不再單張查', async () => {
  const { dir, env } = setup();
  activity(dir, 'issue-close', { issue: 101 });
  activity(dir, 'decision-comment', { issue: 102 });
  const { s106, calls } = make({ withMany: true, comments: { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS } });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(calls.many.length, 1);
  assert.deepEqual([...calls.many[0]].sort(), [101, 102]);
  assert.equal(calls.single.length, 0);
});

test('#1346：有 doc-edit 活動時，另查依據的 ADR 在對話開始之後有提交的列；ADR 比對話舊的列不查', async () => {
  const { dir, env } = setup();
  activity(dir, 'doc-edit', { ts: '2026-12-24T00:00:00.000Z' });
  const sessionStart = Date.parse('2026-12-24T00:00:00.000Z');
  const withNewAdr = make({ comments: { 103: NO_ANSWER }, adrs: { 112: sessionStart + 1000 } });
  const r = await runCheck(withNewAdr.s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /D-03/);
  assert.deepEqual([...new Set([...withNewAdr.calls.single, ...withNewAdr.calls.many.flat()])], [103]);

  const oldAdr = make({ comments: { 103: NO_ANSWER }, adrs: { 112: sessionStart - 1000 } });
  const r2 = await runCheck(oldAdr.s106, stopEv(), mapBlock, { env });
  assert.equal(r2.action, 'allow');
  assert.equal(total(oldAdr.calls), 0);
});

test('#1346：沒有 doc-edit 活動時，ADR 有新提交也不查（只認這個對話改過決策紀錄）', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done', { ts: '2026-12-24T00:00:00.000Z' });
  const { s106, calls } = make({ comments: { 103: NO_ANSWER }, adrs: { 112: Date.parse('2026-12-25T00:00:00Z') } });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(total(calls), 0);
});

test('#1346：圖冊資料夾在對話開始之後有新提交時，查全部的列', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done', { ts: '2026-12-24T00:00:00.000Z' });
  const { s106, calls } = make({ withMany: true, comments: { 101: NO_ANSWER, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: ANSWER_ATLAS }, folder: Date.parse('2026-12-24T01:00:00Z') });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /D-01/);
  assert.deepEqual([...calls.many.flat()].sort(), [101, 102, 103, 104]);
});

test('#1346：圖冊資料夾的提交比對話開始更早時，不因為資料夾而查全部', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done', { ts: '2026-12-24T00:00:00.000Z' });
  const { s106, calls } = make({ comments: {}, folder: Date.parse('2026-12-23T01:00:00Z') });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(total(calls), 0);
});

test('#1346：這個對話發佈過知識庫（atlas-publish）時，查全部的列', async () => {
  const { dir, env } = setup();
  activity(dir, 'atlas-publish');
  const { s106, calls } = make({ withMany: true, comments: { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: NO_ANSWER } });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /D-04/);
  assert.deepEqual([...calls.many.flat()].sort(), [101, 102, 103, 104]);
});

test('#1346：S2-02 是 block 時，過期只看相關的列；頁面張數與編號一致照舊查全部', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 101 });
  const stale = { diagramTime: (_c, s) => (s === 'docs/x/D-02' ? 1000 : null), ticketTime: (_c, n) => (n === 102 ? 5000 : null) };
  const unrelated = make({ comments: { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS }, fresh: stale });
  const ok = await runCheck(unrelated.s106, stopEv(), mapFresh, { env });
  assert.equal(ok.action, 'allow', 'D-02 過期，但這個對話沒動到 #102');

  const miscount = make({ comments: { 101: ANSWER_ATLAS }, fresh: { readPage: () => PAGE(['D-01', 'D-02']) } });
  const bad = await runCheck(miscount.s106, stopEv(), mapFresh, { env });
  assert.equal(bad.action, 'block');
  assert.equal(bad.reason, 'page-missing-ids');
});

test('#1346：關票之前（close）也只查相關的列，這次要關的票算相關', async () => {
  const { dir, env } = setup();
  const closeEv = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 104 -R champagne5722/rent-poc' }, cwd: '/repo' };
  activity(dir, 'worker-done');
  const { s106, calls } = make({ comments: { 104: NO_ANSWER } });
  const r = await runCheck(s106, closeEv, mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.match(r.message, /D-04/);
  assert.deepEqual([...new Set([...calls.single, ...calls.many.flat()])], [104]);
});

test('#1346：沒有活動紀錄的對話（試跑或新對話），不呼叫 gh', async () => {
  const { env } = setup();
  const { s106, calls } = make({ comments: {} });
  const r = await runCheck(s106, stopEv(), mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(total(calls), 0);
});

// ---------- 發佈與提交仍查全部 ----------
test('#1346：提交圖冊目錄（S1-10）仍查全部的列，用一次批次查詢，判斷結果不變', async () => {
  const { env } = setup();
  const calls = { single: [], many: [] };
  const comments = { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: NO_ANSWER };
  const s110 = createAtlasChecks({
    fetchComments: (n) => (calls.single.push(n), comments[n]),
    fetchManyComments: async (ns) => (calls.many.push([...ns]), new Map(ns.map((n) => [n, comments[n]]))),
    readAtlas: () => ATLAS_TEXT,
  }).s110;
  const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'git commit -m x' }, cwd: '/repo' };
  const r = await runCheck(s110, event, mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'no-atlas-answer');
  assert.equal(calls.many.length, 1);
  assert.deepEqual([...calls.many[0]].sort(), [101, 102, 103, 104]);
  assert.equal(calls.single.length, 0);
});

test('#1346：發佈知識庫之前（S1-09）查這個對話送過定案留言的每張票，用一次批次查詢', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 101 });
  activity(dir, 'decision-comment', { issue: 102 });
  const calls = { single: [], many: [] };
  const check = createAtlasPublishCheck({
    fetchComments: (n) => (calls.single.push(n), ANSWER_ATLAS),
    fetchManyComments: async (ns) => (calls.many.push([...ns]), new Map(ns.map((n) => [n, ANSWER_ATLAS]))),
    readAtlas: () => ATLAS_TEXT,
  });
  const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.resolve(here, '../../../docs/km/dist/index.html') }] }, cwd: path.resolve(here, '../../..') };
  const r = await runCheck(check, event, mapBlock, { env });
  assert.equal(r.action, 'allow');
  assert.equal(calls.many.length, 1);
  assert.equal(calls.single.length, 0);
});

test('#1346：發佈知識庫之前（S2-02）仍查全部的列的依據，用一次批次查詢', async () => {
  const { env } = setup();
  const calls = { single: [], many: [] };
  const comments = { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: ANSWER_ATLAS };
  const check = createAtlasFreshCheck({
    fetchComments: (n) => (calls.single.push(n), comments[n]),
    fetchManyComments: async (ns) => (calls.many.push([...ns]), new Map(ns.map((n) => [n, comments[n]]))),
    deps: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => 1, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE },
  }).s202;
  const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.resolve(here, '../../../docs/km/dist/index.html') }] }, cwd: path.resolve(here, '../../..') };
  const r = await runCheck(check, event, mapFresh, { env });
  assert.equal(r.action, 'block', '圖（時間 1）比依據的定案留言（2026-12-01）舊');
  assert.equal(calls.many.length, 1);
  assert.deepEqual([...calls.many[0]].sort(), [101, 102, 103, 104]);
  assert.equal(calls.single.length, 0);
});

// ---------- 留言的批次查詢與分頁 ----------
const comment = (n) => ({ id: `c${n}`, body: `留言 ${n}`, createdAt: `2026-12-01T00:${String(n % 60).padStart(2, '0')}:00Z`, url: `u${n}`, author: { login: 'x' } });
const pageOf = (start, count, hasNext, cursor) => ({ comments: { pageInfo: { hasNextPage: hasNext, endCursor: cursor }, nodes: Array.from({ length: count }, (_, i) => comment(start + i)) } });

test('#1346：ghFetchCommentsMany 一次查多張票；留言超過 100 則的票分頁取完，較新的留言不漏', async () => {
  const queries = [];
  const run = (args) => {
    const query = args.find((a) => a.startsWith('query='));
    queries.push(query);
    const out = {};
    for (const m of query.matchAll(/i(\d+): issue\(number: \d+\) \{ comments\(first: 100(?:, after: "([^"]+)")?\)/g)) {
      const n = Number(m[1]);
      if (n === 7) out[`i${n}`] = m[2] ? pageOf(101, 30, false, null) : pageOf(1, 100, true, 'cur1');
      else if (n === 8) out[`i${n}`] = pageOf(1, 2, false, null);
    }
    return { status: 0, stdout: JSON.stringify({ data: { repository: out } }), stderr: '' };
  };
  const map = await ghFetchCommentsMany([7, 8], { run });
  assert.equal(queries.length, 2, '一次批次加一次續頁');
  assert.equal(queries[0].includes('issue(number: 7)') && queries[0].includes('issue(number: 8)'), true);
  assert.equal(map.get(7).length, 130);
  assert.equal(map.get(7).at(-1).body, '留言 130');
  assert.equal(map.get(7)[0].body, '留言 1');
  assert.equal(map.get(8).length, 2);
});

test('第 3 輪必改 3：ghFetchCommentsMany 一張票是 null 時，那一張不放進 Map，其他票照常回傳；整個查詢失敗才丟 GithubUnavailable', async () => {
  const run = () => ({ status: 1, stdout: JSON.stringify({ data: { repository: { i9: null, i8: pageOf(1, 2, false, null) } }, errors: [{ type: 'NOT_FOUND' }] }), stderr: 'partial' });
  const map = await ghFetchCommentsMany([9, 8], { run });
  assert.equal(map.has(9), false);
  assert.equal(map.get(8).length, 2);
  const down = () => ({ status: 1, stdout: '', stderr: 'boom', error: undefined });
  await assert.rejects(ghFetchCommentsMany([9], { run: down }), GithubUnavailable);
});

test('第 3 輪必改 3：續頁途中失敗時，那一張不放進 Map（不回傳不完整的留言）', async () => {
  const run = (args) => {
    const query = args.find((a) => a.startsWith('query='));
    if (query.includes('after:')) return { status: 1, stdout: '', stderr: 'boom' };
    return { status: 0, stdout: JSON.stringify({ data: { repository: { i7: pageOf(1, 100, true, 'c1'), i8: pageOf(1, 1, false, null) } } }), stderr: '' };
  };
  const map = await ghFetchCommentsMany([7, 8], { run });
  assert.equal(map.has(7), false);
  assert.equal(map.get(8).length, 1);
});

test('第 3 輪必改 3：批次查詢有時間總額時用剩餘的總額當逾時，不用預設的 4 秒', async () => {
  const seen = [];
  const run = (args, opts) => (seen.push(opts.timeoutMs), { status: 0, stdout: JSON.stringify({ data: { repository: { i1: pageOf(1, 1, false, null) } } }), stderr: '' });
  await withGithubBudget(9000, () => ghFetchCommentsMany([1], { run }));
  assert.ok(seen[0] > 4000 && seen[0] <= 9000, `逾時 ${seen[0]}`);
});

test('第 3 輪必改 3（第 4 輪加強）：#101 答「畫，放圖冊」但目錄沒有它、#102 查不到時，逐張查與批次查都明確擋下，原因 not-in-atlas', async () => {
  // #101 的答案是「畫，放圖冊」，圖冊目錄沒有任何一列的依據含 #101：S1-09 該擋。#102 查不到：由單張查詢丟 GithubUnavailable。
  const comments = { 101: ANSWER_ATLAS };
  const single = (n) => {
    if (n in comments) return comments[n];
    throw new GithubUnavailable('查不到');
  };
  const run = () => ({ status: 1, stdout: JSON.stringify({ data: { repository: { i101: { comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: ANSWER_ATLAS } }, i102: null } } }), stderr: 'partial' });
  const many = (ns, o) => ghFetchCommentsMany(ns, { ...o, run });
  const atlas = README([ROW('D-02', '#102')]);
  for (const withMany of [false, true]) {
    const { dir, env } = setup();
    activity(dir, 'issue-close', { issue: 101 });
    activity(dir, 'decision-comment', { issue: 102 });
    const s106 = createProofChecks({ readRegistry: () => REGISTRY, fetchComments: single, ...(withMany ? { fetchManyComments: many } : {}), readAtlas: () => atlas, fresh: { readReadme: () => atlas, readPage: () => PAGE(['D-02']), diagramTime: () => null, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE } }).s106;
    const r = await runCheck(s106, stopEv(), mapBlock, { env });
    assert.equal(r.action, 'block', `withMany=${withMany}：結束回合`);
    assert.equal(r.reason, 'not-in-atlas', `withMany=${withMany}：結束回合`);
    const { dir: dir2, env: env2 } = setup();
    activity(dir2, 'decision-comment', { issue: 101 });
    activity(dir2, 'decision-comment', { issue: 102 });
    const publish = createAtlasPublishCheck({ fetchComments: single, ...(withMany ? { fetchManyComments: many } : {}), readAtlas: () => atlas });
    const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.resolve(here, '../../../docs/km/dist/index.html') }] }, cwd: path.resolve(here, '../../..') };
    const p = await runCheck(publish, event, mapBlock, { env: env2 });
    assert.equal(p.action, 'block', `withMany=${withMany}：發佈`);
    assert.equal(p.reason, 'not-in-atlas', `withMany=${withMany}：發佈`);
  }
});

test('第 3 輪必改 4：同一次發佈，S1-02、S2-02、S1-09 合計每張票只查一次（共用同一份快取）', async () => {
  const { dir, env } = setup();
  activity(dir, 'decision-comment', { issue: 101 });
  const seen = [];
  const comments = { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: ANSWER_ATLAS };
  const store = createCommentStore({
    fetchComments: (n) => (seen.push(n), comments[n]),
    fetchMany: async (ns) => (seen.push(...ns), new Map(ns.map((n) => [n, comments[n]]))),
  });
  const repo = path.resolve(here, '../../..');
  const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.join(repo, 'docs/km/dist/index.html') }] }, cwd: repo };
  const s102 = createDiagramSourceCheck({ store, readAtlas: () => ATLAS_TEXT, ticketExists: () => true });
  const s202 = createAtlasFreshCheck({ store, deps: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => 1, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE } }).s202;
  const s109 = createAtlasPublishCheck({ store, readAtlas: () => ATLAS_TEXT });
  const map = { ...mapFresh, atlasLegacy: { ids: [] } };
  const r1 = await runCheck(s102, event, map, { env });
  assert.notEqual(r1.reason, 'github-unavailable');
  assert.deepEqual([...seen].sort(), [101, 102, 103, 104], 'S1-02 先用共用快取批次取回全部依據的票');
  await runCheck(s202, event, map, { env });
  await runCheck(s109, event, map, { env });
  assert.equal(seen.length, new Set(seen).size, `有票查了不只一次：${seen}`);
  assert.deepEqual([...new Set(seen)].sort(), [101, 102, 103, 104]);
});

test('第 3 輪建議：關票時 createAtlasChecks 與 createProofChecks 共用一份快取，同一張票只查一次', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done');
  const seen = [];
  const store = createCommentStore({ fetchComments: (n) => (seen.push(n), NO_ANSWER) });
  const closeEv = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 104 -R champagne5722/rent-poc' }, cwd: '/repo' };
  const checks = createAtlasChecks({ store, readAtlas: () => ATLAS_TEXT });
  const s106 = createProofChecks({ store, readRegistry: () => REGISTRY, readAtlas: () => ATLAS_TEXT, fresh: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => null, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE } }).s106;
  await runCheck(checks.s108, closeEv, mapBlock, { env });
  await runCheck(checks.s109, closeEv, mapBlock, { env });
  await runCheck(s106, closeEv, mapBlock, { env });
  assert.equal(seen.filter((n) => n === 104).length, 1);
});
test('#1346：ghFetchCommentsMany 把票分批，每批不超過 40 張', async () => {
  const sizes = [];
  const run = (args) => {
    const query = args.find((a) => a.startsWith('query='));
    const nums = [...query.matchAll(/i(\d+): issue/g)].map((m) => m[1]);
    sizes.push(nums.length);
    return { status: 0, stdout: JSON.stringify({ data: { repository: Object.fromEntries(nums.map((n) => [`i${n}`, pageOf(1, 1, false, null)])) } }), stderr: '' };
  };
  const nums = Array.from({ length: 95 }, (_, i) => i + 1);
  const map = await ghFetchCommentsMany(nums, { run });
  assert.equal(map.size, 95);
  assert.deepEqual(sizes, [40, 40, 15]);
});

test('#1346：createCommentStore：同一張票只查一次，批次查詢的結果直接取用，批次沒回的票退回單張查', async () => {
  const batches = [];
  const singles = [];
  const store = createCommentStore({
    fetchComments: (n) => (singles.push(n), [{ body: `s${n}` }]),
    fetchMany: async (ns) => (batches.push([...ns]), new Map(ns.filter((n) => n !== 3).map((n) => [n, [{ body: `m${n}` }]]))),
  });
  await store.prefetch([1, 2, 1]);
  await store.prefetch([1, 2]);
  assert.deepEqual(batches, [[1, 2]]);
  assert.deepEqual(await store.get(1), [{ body: 'm1' }]);
  assert.deepEqual(await store.get(2), [{ body: 'm2' }]);
  assert.deepEqual(singles, []);
  await store.prefetch([3]);
  assert.deepEqual(await store.get(3), [{ body: 's3' }], '批次沒回的票退回單張查');
  await store.get(3);
  assert.deepEqual(singles, [3]);
});

test('第 4 輪必改 1：查詢失敗不留在快取：單張第一次失敗，第二次重查；進行中的查詢共用；成功的只查一次', async () => {
  let calls = 0;
  const store = createCommentStore({ fetchComments: async () => { calls += 1; if (calls === 1) throw new GithubUnavailable('第一次失敗'); return [{ body: 'ok' }]; } });
  await assert.rejects(store.get(5), GithubUnavailable);
  assert.deepEqual(await store.get(5), [{ body: 'ok' }]);
  await store.get(5);
  assert.equal(calls, 2, '失敗後重查一次，成功後不再查');
  let n2 = 0;
  const slow = createCommentStore({ fetchComments: async () => { n2 += 1; await new Promise((r) => setTimeout(r, 20)); return []; } });
  await Promise.all([slow.get(7), slow.get(7), slow.get(7)]);
  assert.equal(n2, 1, '進行中的查詢共用');
});

test('第 4 輪必改 1：批次失敗時整批每一筆都移除，之後各張重查，第二個批次成功後不再查', async () => {
  let many = 0;
  const singles = [];
  const store = createCommentStore({
    fetchComments: (n) => (singles.push(n), [{ body: `s${n}` }]),
    fetchMany: async (ns) => { many += 1; if (many === 1) throw new GithubUnavailable('批次失敗'); return new Map(ns.map((n) => [n, [{ body: `m${n}` }]])); },
  });
  await store.prefetch([1, 2]);
  assert.deepEqual(await store.get(1), [{ body: 's1' }], '批次失敗後，那一張重查（單張）');
  assert.deepEqual(await store.get(2), [{ body: 's2' }]);
  await store.prefetch([3, 4]);
  assert.deepEqual(await store.get(3), [{ body: 'm3' }]);
  await new Promise((r) => setTimeout(r, 10));
  assert.deepEqual(await store.get(3), [{ body: 'm3' }]);
  assert.equal(many, 2, '第二個批次成功後不再查');
  assert.deepEqual(singles, [1, 2]);
});

test('第 4 輪必改 1(a)：關票時單張第一次失敗、第二次成功：S1-08 放行（note），S1-09 擋下（共用快取不記住失敗）', async () => {
  const { env } = setup();
  let calls = 0;
  const store = createCommentStore({ fetchComments: () => { calls += 1; if (calls === 1) throw new GithubUnavailable('第一次失敗'); return ANSWER_ATLAS; } });
  const checks = createAtlasChecks({ store, readAtlas: () => README([ROW('D-02', '#102')]) });
  const closeEv = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 101' }, cwd: '/repo' };
  const r108 = await runCheck(checks.s108, closeEv, mapBlock, { env });
  assert.equal(r108.action, 'note');
  assert.equal(r108.reason, 'github-unavailable');
  const r109 = await runCheck(checks.s109, closeEv, mapBlock, { env });
  assert.equal(r109.action, 'block');
  assert.equal(r109.reason, 'not-in-atlas');
});

test('第 4 輪必改 1(b)：發佈時批次第一次失敗：S1-02 放行（note），S2-02 擋下（共用快取不記住失敗）', async () => {
  const { env } = setup();
  let many = 0;
  const comments = { 101: ANSWER_ATLAS, 102: ANSWER_ATLAS, 103: ANSWER_ATLAS, 104: ANSWER_ATLAS };
  const store = createCommentStore({
    fetchComments: () => { throw new GithubUnavailable('單張也查不到'); },
    fetchMany: async (ns) => { many += 1; if (many === 1) throw new GithubUnavailable('批次失敗'); return new Map(ns.map((n) => [n, comments[n]])); },
  });
  const repo = path.resolve(here, '../../..');
  const event = { session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.join(repo, 'docs/km/dist/index.html') }] }, cwd: repo };
  const s102 = createDiagramSourceCheck({ store, readAtlas: () => ATLAS_TEXT, ticketExists: () => true });
  const s202 = createAtlasFreshCheck({ store, deps: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => 1, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE } }).s202;
  const r1 = await runCheck(s102, event, mapBlock, { env });
  assert.equal(r1.action, 'note');
  assert.equal(r1.reason, 'github-unavailable');
  const r2 = await runCheck(s202, event, mapFresh, { env });
  assert.equal(r2.action, 'block');
  assert.equal(r2.reason, 'stale-no-exemption');
});

// ---------- 時間總額 ----------
const fakeGh = (script) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-gh-'));
  const file = path.join(dir, 'gh');
  fs.writeFileSync(file, `#!/bin/sh\n${script}\n`, { mode: 0o755 });
  return { dir, env: { PATH: `${dir}:/usr/bin:/bin` } };
};

test('#1346：時間總額的值：結束回合 10 秒，關票與提交與發佈前 8 秒，子代理的結束與回報不套用', () => {
  assert.equal(GITHUB_BUDGET_STOP_MS, 10000);
  assert.equal(GITHUB_BUDGET_GATE_MS, 8000);
  assert.equal(githubBudgetMs({ hook_event_name: 'Stop' }), 10000);
  assert.equal(githubBudgetMs({ hook_event_name: 'PreToolUse', tool_name: 'Bash' }), 8000);
  assert.equal(githubBudgetMs({ hook_event_name: 'SubagentStop' }), null);
  assert.equal(githubBudgetMs({ hook_event_name: 'PreToolUse', tool_name: 'SubagentHandback' }), null);
  assert.equal(githubBudgetMs({ hook_event_name: 'Stop', agent_id: 'a1' }), null);
});

test('#1346：查詢卡住時，在時間總額內放行（丟 GithubUnavailable），不等單項逾時，之後的查詢不再開 gh', async () => {
  const marker = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-mark-')), 'calls');
  const { env } = fakeGh(`echo x >> "${marker}"\nsleep 30`);
  const t0 = Date.now();
  await withGithubBudget(600, async () => {
    assert.throws(() => ghText(['issue', 'view', '1'], { env, timeoutMs: 20000 }), GithubUnavailable);
    const first = Date.now() - t0;
    assert.ok(first < 5000, `第一次查詢花了 ${first} ms`);
    const t1 = Date.now();
    assert.throws(() => ghText(['issue', 'view', '2'], { env, timeoutMs: 20000 }), GithubUnavailable);
    assert.ok(Date.now() - t1 < 200, '時間總額用完後立即丟錯');
  });
  assert.equal(fs.readFileSync(marker, 'utf8').trim().split('\n').length, 1, '用完之後沒有再開 gh');
});

test('#1346：沒有時間總額時，gh 的行為不變（回傳輸出）', () => {
  const { env } = fakeGh('echo ok');
  assert.equal(ghText(['x'], { env }).trim(), 'ok');
});

test('#1346：runCheck 在查詢卡住時放行並留 github-unavailable，整次執行不超過時間總額', async () => {
  const { dir, env } = setup();
  const { env: ghEnv } = fakeGh('sleep 30');
  activity(dir, 'issue-close', { issue: 101 });
  const check = createProofChecks({
    readRegistry: () => REGISTRY,
    fetchComments: (n) => JSON.parse(ghText(['issue', 'view', String(n)], { env: ghEnv, timeoutMs: 20000 })),
    readAtlas: () => ATLAS_TEXT,
    fresh: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => null, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE },
  }).s106;
  const t0 = Date.now();
  const r = await withGithubBudget(700, () => runCheck(check, stopEv(), mapBlock, { env }));
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.ok(Date.now() - t0 < 8000);
});

// ---------- 判斷紀錄與統計 ----------
test('#1346：判斷紀錄多一個執行毫秒數 ms，不含提示、回覆與留言', async () => {
  const { dir, env } = setup();
  activity(dir, 'worker-done');
  const { s106 } = make();
  await runCheck(s106, stopEv(), mapBlock, { env });
  const rec = readJsonl(decisionLogPath(dir, SID))[0];
  assert.equal(rec.check, 'S1-06');
  assert.equal(rec.reason, 'all-rows-ok');
  assert.equal(Number.isInteger(rec.ms), true);
  assert.ok(rec.ms >= 0 && rec.ms < 60000);
  assert.deepEqual(Object.keys(rec).sort(), ['action', 'agent_id', 'agent_type', 'check', 'event_keys', 'ms', 'reason', 'session_id', 'status', 'ts', 'type']);
});

test('#1346：gate-stats 顯示每個檢查、原因代號的平均與最長毫秒數', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-stats-'));
  const rec = (ms, reason = 'all-rows-ok', action = 'allow') => JSON.stringify({ type: 'check:S1-06', check: 'S1-06', status: 'block', reason, action, ms, ts: '2026-12-24T00:00:00Z', session_id: 's' });
  fs.writeFileSync(path.join(dir, 's.decisions.jsonl'), [rec(100), rec(300), rec(2000, 'no-atlas-answer', 'block'), JSON.stringify({ type: 'check:S1-06', check: 'S1-06', status: 'block', reason: 'all-rows-ok', action: 'allow', ts: '2026-12-24T00:00:00Z' })].join('\n'));
  const stats = computeStats([dir]);
  const row = stats.groups.find((g) => g.reason === 'all-rows-ok');
  assert.equal(row.total, 3);
  assert.equal(row.timed, 2);
  assert.equal(row.ms_avg, 200);
  assert.equal(row.ms_max, 300);
  assert.equal(stats.groups.find((g) => g.reason === 'no-atlas-answer').ms_max, 2000);
  assert.match(formatStats(stats), /最長 300 ms/);
});

// ---------- 啟動真的 hook 程式：假 gh 計數，確認 hook 真的共用快取（第 4 輪建議）----------
// 假 gh 是放在暫存資料夾的 node 腳本：每次呼叫把查到的票號記進檔案，每張票回覆一則「畫，放圖冊」的定案留言（讓 S1-02 通過、後面的檢查才會跑）。只靠 PATH，不連線。
function hookRun(script, event, prepare = () => {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-hook-'));
  const log = path.join(dir, 'gh-calls');
  const gh = path.join(dir, 'gh');
  fs.writeFileSync(gh, `#!${process.execPath}
const fs = require('node:fs');
const args = process.argv.slice(2);
const C = { id: 'c', body: '【定案】\\n圖的答案：畫，放圖冊。使用者原話：「畫，放圖冊」', createdAt: '2020-01-01T00:00:00Z', url: 'u', author: { login: 'x' } };
const q = args.find((a) => a.startsWith('query=')) || '';
const nums = [...q.matchAll(/issue\\(number: (\\d+)\\)/g)].map((m) => m[1]);
if (args[0] === 'api' && args[1] === 'graphql') {
  fs.appendFileSync(${JSON.stringify(log)}, nums.join(',') + '\\n');
  const repo = {};
  for (const n of nums) repo['i' + n] = { comments: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [C] } };
  console.log(JSON.stringify({ data: { repository: repo } }));
} else if (args[0] === 'issue' && args[1] === 'view') {
  fs.appendFileSync(${JSON.stringify(log)}, args[2] + '\\n');
  console.log(JSON.stringify({ comments: [C] }));
} else {
  process.exit(1);
}
`, { mode: 0o755 });
  const logs = path.join(dir, 'logs');
  fs.mkdirSync(logs, { recursive: true });
  prepare(logs);
  const r = spawnSync(process.execPath, [path.join(here, script)], {
    input: JSON.stringify({ session_id: SID, ...event }),
    encoding: 'utf8',
    env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, SKILL_FLOW_LOG_DIR: logs },
    timeout: 60000,
  });
  const calls = fs.existsSync(log) ? fs.readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : [];
  const decided = readJsonl(decisionLogPath(logs, SID)).map((d) => d.check);
  return { r, calls, tickets: calls.flatMap((l) => l.split(',')), decided };
}

test('第 4 輪建議：tool-gate 真的啟動：發佈知識庫時 S1-02、S2-02、S1-09 共用快取，同一張票只查一次，三道都有跑', () => {
  // 用暫存的 git repo 放一份最小的圖冊（兩列、依據 #585 #587 與 #586、頁面張數一致），不受這個 repo 目前的圖冊狀態影響
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-atlas-'));
  fs.mkdirSync(path.join(repo, 'docs/design-atlas'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/design-atlas/README.md'), README([ROW('D-81', '#585、#587'), ROW('D-82', '#586')]));
  fs.writeFileSync(path.join(repo, 'docs/design-atlas/index.html'), PAGE(['D-81', 'D-82']));
  fs.mkdirSync(path.join(repo, 'docs/design-atlas/diagrams'));
  fs.mkdirSync(path.join(repo, 'docs/km/dist'), { recursive: true });
  fs.writeFileSync(path.join(repo, 'docs/km/dist/index.html'), '<html>知識庫</html>');
  fs.writeFileSync(path.join(repo, 'docs/km/dist', DIGEST_FILE), JSON.stringify({ digest: atlasDigest(path.join(repo, 'docs/design-atlas')) }));
  const git = (...a) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd: repo, encoding: 'utf8' });
  git('init', '-q', '-b', 'dev');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  // 先寫一筆 decision-comment（票號是目錄裡已有的 #585），S1-09 才真的查票
  const prepare = (logs) => appendRecord(loadLogPath(logs, SID), { ...baseRecord('activity', stopEv()), kind: 'decision-comment', issue: 585 });
  const { r, calls, tickets, decided } = hookRun('tool-gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.join(repo, 'docs/km/dist/index.html') }] }, cwd: repo }, prepare);
  assert.notEqual(r.status, null, r.stderr);
  assert.equal(r.status, 0, `沒有擋下：${r.stderr.slice(0, 200)}`);
  assert.deepEqual([...new Set(tickets)].sort(), ['585', '586', '587']);
  assert.equal(tickets.length, new Set(tickets).size, `有票查了不只一次：${tickets}`);
  assert.equal(calls.length, 1, `三道檢查合計只用一次批次查詢：${calls}`);
  for (const id of ['S1-02', 'S2-02', 'S1-09']) assert.ok(decided.includes(id), `${id} 有跑：${decided}`);
});

test('第 4 輪建議：atlas-gate 真的啟動：關票時 S1-08、S1-09 與 S1-06 共用快取，同一張票只查一次，S1-06 查了相關列的依據', () => {
  const repo = path.resolve(here, '../../..');
  const { r, tickets, decided } = hookRun('atlas-gate.mjs', { hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 'gh issue close 585 -R champagne5722/rent-poc' }, cwd: repo });
  assert.notEqual(r.status, null, r.stderr);
  assert.ok(tickets.includes('585'), '查了要關的票');
  // D-01 的依據是 #585、#587、#586：S1-06 把這一列算成相關，一併查它的依據
  assert.ok(tickets.includes('587') && tickets.includes('586'), `S1-06 沒有查相關列的依據：${tickets}`);
  assert.ok(decided.includes('S1-06'), `S1-06 有跑：${decided}`);
  assert.equal(tickets.length, new Set(tickets).size, `有票查了不只一次：${tickets}`);
});

// ---------- 第 5 輪：批次卡住時替後面的檢查留時間 ----------
test('第 5 輪必改 1：批次逾時 = min(剩餘, max(4000, 剩餘 - 4000))：結束回合開始時 6 秒，發佈、關票、提交 4 秒，沒有總額 30 秒；續頁同一算法', async () => {
  const seen = [];
  const run = (args, opts) => {
    seen.push(opts.timeoutMs);
    const first = !args.find((a) => a.startsWith('query=')).includes('after:');
    return { status: 0, stdout: JSON.stringify({ data: { repository: { i1: first ? pageOf(1, 100, true, 'c1') : pageOf(101, 1, false, null) } } }), stderr: '' };
  };
  await withGithubBudget(GITHUB_BUDGET_STOP_MS, () => ghFetchCommentsMany([1], { run }));
  assert.ok(seen[0] > 5800 && seen[0] <= 6000, `結束回合 ${seen[0]}`);
  assert.ok(seen[1] > 5800 && seen[1] <= 6000, `續頁 ${seen[1]}`);
  seen.length = 0;
  await withGithubBudget(GITHUB_BUDGET_GATE_MS, () => ghFetchCommentsMany([1], { run }));
  assert.ok(seen[0] > 3800 && seen[0] <= 4000, `關票與發佈 ${seen[0]}`);
  seen.length = 0;
  await ghFetchCommentsMany([1], { run });
  assert.equal(seen[0], 30000);
  seen.length = 0;
  await withGithubBudget(2500, () => ghFetchCommentsMany([1], { run }));
  assert.ok(seen[0] <= 2500, '剩餘不到 4 秒時不超過剩餘');
});

test('第 5 輪必改 1：結束回合時 S1-06 的批次卡住，後面需要查 GitHub 的檢查仍查得到並擋下', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1346-hang-'));
  fs.writeFileSync(path.join(dir, 'gh'), `#!/bin/sh
case "$*" in
  *graphql*) sleep 30 ;;
  *) printf '%s\\n' '{"comments":[{"body":"【定案】\\n圖的答案：不畫。主控定案：「純文字流程」。影響商業走向：否","createdAt":"2026-12-01T00:00:00Z"}]}' ;;
esac
`, { mode: 0o755 });
  const { dir: logDir, env } = setup();
  activity(logDir, 'decision-comment', { issue: 101 });
  const oldPath = process.env.PATH;
  process.env.PATH = `${dir}:${oldPath}`;
  try {
    const s106 = createProofChecks({ readRegistry: () => REGISTRY, readAtlas: () => ATLAS_TEXT, fresh: { readReadme: () => ATLAS_TEXT, readPage: () => PAGE_ALL, diagramTime: () => null, adrTime: () => null, folderTime: () => null, ...PUBLISHABLE } }).s106;
    const t0 = Date.now();
    const r = await withGithubBudget(GITHUB_BUDGET_STOP_MS, () => runCheck(s106, { ...stopEv(), cwd: path.resolve(here, '../../..') }, mapBlock, { env }));
    const took = Date.now() - t0;
    assert.equal(r.action, 'block', `批次卡住時用掉全部總額會放行；實際 ${r.action}/${r.reason}，${took} ms`);
    assert.equal(r.reason, 'no-atlas-answer');
    assert.ok(took < 9500, `${took} ms`);
  } finally {
    process.env.PATH = oldPath;
  }
}, { timeout: 30000 });
