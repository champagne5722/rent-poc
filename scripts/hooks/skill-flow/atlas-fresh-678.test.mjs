// #678 的測試：S2-02 高層設計圖比它依據的決定舊。接縫是 runCheck 的入口、runStopChecks 與 S1-06。
// 案例的出處：#678 的驗收條件。沒有真實案例，最接近的假操作是：依據的票有新的定案留言，圖沒有換，更新紀錄也沒有寫。
// GitHub 與 git 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { createAtlasFreshCheck, exemptionReason, judgePublish, parseUpdateLog, atlasRows } from './atlas-fresh-checks.mjs';
import { GithubUnavailable, runCheck } from './check-lib.mjs';
import { appendRecord, baseRecord, decisionLogPath, loadLogPath } from './lib.mjs';
import { createProofChecks } from './proof-checks.mjs';
import { createStopChecks } from './stop-checks.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(here, '../../..');
const REAL_MAP = JSON.parse(fs.readFileSync(path.join(here, 'skill-map.json'), 'utf8'));
const mapWith = (status) => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S2-02': { status } } });
const mapBlock = mapWith('block');
const mapLog = mapWith('log-only');
const SID = 's678';

const setup = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-678-'));
  return { dir, env: { ...process.env, SKILL_FLOW_LOG_DIR: dir } };
};
const readJsonl = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []);
const stopEv = () => ({ session_id: SID, hook_event_name: 'Stop', cwd: '/repo' });
const publishEv = () => ({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.join(REPO, 'docs/design-atlas/index.html') }] }, cwd: REPO });
const activity = (dir, kind, ts) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind, ...(ts ? { ts } : {}) });

const T = (s) => Date.parse(s);
const ROW = (id, basis, source = `docs/x/${id}`) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 2026-12-06 | \`${source}\` | ${basis} |`;
const README = (rows, log = []) =>
  ['# 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, '', '## 更新紀錄', '', ...log, ''].join('\n');
const PAGE = (ids, extra = '') => `<p class="jump"><a>需求（${ids.length} 張）</a></p>${ids.map((i) => `<span class="no">${i}</span>`).join('')}${extra}`;

// 假資料：D-07 的圖 2026-12-06 提交，依據 #604 的定案留言在 2026-12-07
const make = ({ readme, page, diagram = {}, tickets = {}, adrs = {}, folder = null, unavailable = false } = {}) =>
  createAtlasFreshCheck({
    deps: {
      readReadme: () => readme,
      readPage: () => page,
      diagramTime: (_c, source) => diagram[source] ?? null,
      adrTime: (_c, n) => adrs[n] ?? null,
      ticketTime: (_c, n) => {
        if (unavailable) throw new GithubUnavailable();
        return tickets[n] ?? null;
      },
      folderTime: () => folder,
    },
  }).s202;

const STALE_README = README([ROW('D-07', '#604')]);
const stale = { diagram: { 'docs/x/D-07': T('2026-12-06T10:00:00Z') }, tickets: { 604: T('2026-12-07T10:00:00Z') } };

test('S2-02：假操作，依據的票有新的定案留言，圖沒有換也沒有更新紀錄，結束回合會被擋下（log-only 時記為 warn），訊息寫出缺什麼與怎麼補', async () => {
  const { dir, env } = setup();
  const check = make({ readme: STALE_README, page: PAGE(['D-07']), ...stale });
  const r = await runCheck(check, stopEv(), mapLog, { env });
  assert.equal(r.action, 'warn');
  assert.equal(r.reason, 'stale-no-exemption');
  assert.match(r.message, /D-07/);
  assert.match(r.message, /#604/);
  assert.match(r.message, /這次不需要換/);
  assert.match(r.message, /換圖並重新發佈/);
  assert.equal(readJsonl(decisionLogPath(dir, SID)).at(-1).check, 'S2-02');
});

test('S2-02：假操作，同樣的過期，發佈頁面之前也被擋下', async () => {
  const { env } = setup();
  const r = await runCheck(make({ readme: STALE_README, page: PAGE(['D-07']), ...stale }), publishEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'stale-no-exemption');
  assert.match(r.message, /發佈被擋下/);
});

test('S2-02：狀態是 log-only 時發佈頁面只記錄，不擋', async () => {
  const { dir, env } = setup();
  const r = await runCheck(make({ readme: STALE_README, page: PAGE(['D-07']), ...stale }), publishEv(), mapLog, { env });
  assert.equal(r.action, 'warn');
  assert.equal(readJsonl(decisionLogPath(dir, SID)).at(-1).action, 'warn');
});

test('S2-02：照規則做，更新紀錄有「這次不需要換」、理由，比依據新，理由顯示在頁面上，放行', async () => {
  const { env } = setup();
  const readme = README([ROW('D-07', '#604')], ['- 2026-12-08：D-07 依據 #604 有新留言，這次不需要換。理由：新留言只改了用詞，圖的內容沒有變。']);
  const page = PAGE(['D-07'], '<li>D-07 這次不需要換。理由：新留言只改了用詞，圖的內容沒有變。</li>');
  const r = await runCheck(make({ readme, page, ...stale }), stopEv(), mapLog, { env });
  assert.equal(r.action, 'allow');
  assert.equal(r.reason, 'atlas-fresh');
});

test('S2-02：更新紀錄的日期比依據的變更早，仍然被擋下', async () => {
  const { env } = setup();
  const readme = README([ROW('D-07', '#604')], ['- 2026-12-05：D-07 依據 #604，這次不需要換，因為內容沒變。']);
  const r = await runCheck(make({ readme, page: PAGE(['D-07'], '因為內容沒變'), ...stale }), stopEv(), mapLog, { env });
  assert.equal(r.reason, 'stale-no-exemption');
});

test('S2-02：更新紀錄沒有寫依據，或沒有寫理由，被擋下', async () => {
  const { env } = setup();
  const noBasis = README([ROW('D-07', '#604')], ['- 2026-12-08：D-07 這次不需要換，因為內容沒變。']);
  const noReason = README([ROW('D-07', '#604')], ['- 2026-12-08：D-07 依據 #604，這次不需要換。']);
  assert.equal((await runCheck(make({ readme: noBasis, page: PAGE(['D-07']), ...stale }), stopEv(), mapLog, { env })).reason, 'stale-no-exemption');
  assert.equal((await runCheck(make({ readme: noReason, page: PAGE(['D-07']), ...stale }), stopEv(), mapLog, { env })).reason, 'stale-no-exemption');
});

test('S2-02：理由沒有顯示在頁面上，被擋下，訊息帶出整句理由', async () => {
  const { env } = setup();
  const readme = README([ROW('D-07', '#604')], ['- 2026-12-08：D-07 依據 #604，這次不需要換：新留言只改了用詞。']);
  const r = await runCheck(make({ readme, page: PAGE(['D-07']), ...stale }), stopEv(), mapLog, { env });
  assert.equal(r.reason, 'exemption-not-on-page');
  assert.match(r.message, /新留言只改了用詞/);
});

test('S2-02：圖比依據新，放行。依據是決策紀錄時取那個檔的提交時間', async () => {
  const { env } = setup();
  const fresh = make({ readme: README([ROW('D-07', '#604')]), page: PAGE(['D-07']), diagram: { 'docs/x/D-07': T('2026-12-08T00:00:00Z') }, tickets: { 604: T('2026-12-07T10:00:00Z') } });
  assert.equal((await runCheck(fresh, stopEv(), mapLog, { env })).action, 'allow');
  const adr = make({ readme: README([ROW('D-09', 'ADR-0009')]), page: PAGE(['D-09']), diagram: { 'docs/x/D-09': T('2026-12-06T00:00:00Z') }, adrs: { 9: T('2026-12-07T00:00:00Z') } });
  const r = await runCheck(adr, stopEv(), mapLog, { env });
  assert.equal(r.reason, 'stale-no-exemption');
  assert.match(r.message, /ADR-0009/);
});

test('S2-02：頁面少一個編號，被擋下', async () => {
  const { env } = setup();
  const readme = README([ROW('D-01', '#1'), ROW('D-02', '#2')]);
  const r = await runCheck(make({ readme, page: `（1 張）<span>D-01</span>` }), stopEv(), mapLog, { env });
  assert.equal(r.action, 'warn');
  assert.match(r.message, /D-02/);
  assert.match(r.message, /page-missing-ids|沒有這幾個編號/);
});

test('S2-02：頁面寫的張數不等於目錄的列數，被擋下；沒有寫張數也被擋下', async () => {
  const { env } = setup();
  const readme = README([ROW('D-01', '#1'), ROW('D-02', '#2')]);
  const r = await runCheck(make({ readme, page: `（3 張）D-01 D-02` }), stopEv(), mapLog, { env });
  assert.equal(r.reason, 'page-count-mismatch');
  const none = await runCheck(make({ readme, page: `D-01 D-02` }), stopEv(), mapLog, { env });
  assert.equal(none.reason, 'page-count-missing');
  const ok = await runCheck(make({ readme, page: `（1 張）（1 張）D-01 D-02` }), stopEv(), mapLog, { env });
  assert.equal(ok.action, 'allow');
});

test('S2-02：圖冊資料夾提交之後沒有發佈，結束回合被擋下；發佈在提交之後放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'user-reply', '2026-12-08T00:00:00.000Z');
  const readme = README([ROW('D-01', '#1')]);
  const blocked = await runCheck(make({ readme, page: PAGE(['D-01']), folder: T('2026-12-08T05:00:00Z') }), stopEv(), mapLog, { env });
  assert.equal(blocked.reason, 'not-published-after-commit');
  assert.match(blocked.message, /發佈步驟/);
  activity(dir, 'atlas-publish', '2026-12-08T06:00:00.000Z');
  const ok = await runCheck(make({ readme, page: PAGE(['D-01']), folder: T('2026-12-08T05:00:00Z') }), stopEv(), mapLog, { env });
  assert.equal(ok.action, 'allow');
});

test('S2-02：發佈檢查只管這個對話的提交。對話開始之前的提交不算', () => {
  assert.equal(judgePublish({ folderMs: T('2026-12-01T00:00:00Z'), publishMs: null, sessionMs: T('2026-12-08T00:00:00Z') }), null);
  assert.equal(judgePublish({ folderMs: null, publishMs: null, sessionMs: 1 }), null);
  assert.equal(judgePublish({ folderMs: 200, publishMs: null, sessionMs: Number.NaN }), null, '對話沒有紀錄時不查');
  assert.equal(judgePublish({ folderMs: 200, publishMs: 100, sessionMs: 50 }).reason, 'not-published-after-commit');
});

test('S2-02：查不到 GitHub 時放行並留 github-unavailable', async () => {
  const { dir, env } = setup();
  const r = await runCheck(make({ readme: STALE_README, page: PAGE(['D-07']), unavailable: true, diagram: stale.diagram }), stopEv(), mapLog, { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(decisionLogPath(dir, SID)).at(-1).reason, 'github-unavailable');
});

test('S2-02：子代理的結束回合與不是圖冊頁面的工具呼叫不適用', async () => {
  const { env } = setup();
  const check = make({ readme: STALE_README, page: PAGE(['D-07']), ...stale });
  assert.equal((await runCheck(check, { ...stopEv(), agent_id: 'a1' }, mapBlock, { env })).reason, 'not-applicable');
  const other = { ...publishEv(), tool_input: { files: [{ as: 'x.html', path: '/tmp/none.html' }] } };
  assert.equal((await runCheck(check, other, mapBlock, { env })).reason, 'not-applicable');
});

test('S2-02：狀態是 block 時，結束回合由 S1-06 的高層設計圖列查，自己不重複擋', async () => {
  const { env } = setup();
  const check = make({ readme: STALE_README, page: PAGE(['D-07']), ...stale });
  assert.equal((await runCheck(check, stopEv(), mapBlock, { env })).reason, 'covered-by-s1-06');
});

// ---------- S1-06 的高層設計圖列 ----------
const REGISTRY = [
  '| 使用者要看的證明 | 從哪裡產生 | 什麼時候必須更新 | 怎樣算過期 | 成品的位置 | 更新步驟的位置 |',
  '| -- | -- | -- | -- | -- | -- |',
  '| 高層設計圖 | 決策紀錄 | 決定一改 | 比決定舊 | 設計圖冊 | `docs/design-atlas/README.md` |',
  '',
].join('\n');
const proofCheck = (staleDeps) =>
  createProofChecks({
    readRegistry: () => REGISTRY,
    // 目錄與 S2-02 的 README 是同一份，依據 #604 的答案是「畫，放圖冊」（#1346：範圍從目錄算出）
    fetchComments: () => [{ body: '【定案】\n圖的答案：畫，放圖冊。使用者原話：「畫，放圖冊」', createdAt: '2026-12-01T00:00:00Z' }],
    readAtlas: () => staleDeps.readReadme(),
    fresh: staleDeps,
  }).s106;
const freshDeps = ({ readme, page, diagram, tickets }) => ({
  readReadme: () => readme,
  readPage: () => page,
  diagramTime: (_c, s) => diagram[s] ?? null,
  adrTime: () => null,
  ticketTime: (_c, n) => tickets[n] ?? null,
  folderTime: () => null,
});

test('S1-06：S2-02 的狀態是 block 時，高層設計圖列帶上過期的判斷；log-only 時不擋', async () => {
  const { dir, env } = setup();
  // 這個對話送過 #604 的定案留言，依據含 #604 的 D-07 才算相關（#1346）
  appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind: 'decision-comment', issue: 604 });
  const deps = freshDeps({ readme: STALE_README, page: PAGE(['D-07']), ...stale });
  const mapS106 = (s) => ({ ...REAL_MAP, enforce: true, checks: { ...REAL_MAP.checks, 'S1-06': { status: 'block' }, 'S2-02': { status: s } } });
  const blocked = await runCheck(proofCheck(deps), stopEv(), mapS106('block'), { env });
  assert.equal(blocked.action, 'block');
  assert.match(blocked.message, /S2-02/);
  assert.match(blocked.message, /D-07/);
  const logged = await runCheck(proofCheck(deps), stopEv(), mapS106('log-only'), { env });
  assert.equal(logged.action, 'allow');
});

// ---------- 接上檢查表與活動紀錄 ----------
test('結束回合的檢查清單有 S2-02，輸出工具表的發佈頁面帶 S2-02，對照表登記為 block', () => {
  assert.ok(createStopChecks({}).some((c) => c.id === 'S2-02'));
  assert.equal(REAL_MAP.checks['S2-02'].status, 'block');
  const row = REAL_MAP.outputTools.tools.find((t) => t.kind === '發佈頁面');
  assert.deepEqual(row.checks, ['S1-02', 'S2-02']);
});

test('活動紀錄：發佈圖冊頁面記 atlas-publish，發佈別的頁面不記', () => {
  assert.deepEqual(extractProofActivities(publishEv(), REAL_MAP, REPO), [{ kind: 'atlas-publish' }]);
  const other = { ...publishEv(), tool_input: { files: [{ as: 'index.html', path: '/tmp/some-other-page.html' }] } };
  assert.deepEqual(extractProofActivities(other, REAL_MAP, REPO), []);
});

// ---------- 解析 ----------
test('解析：更新紀錄的日期與時間、理由、目錄的決策紀錄編號', () => {
  const log = parseUpdateLog(README([], ['- 2026-12-08 09:30：甲', '- 2026-12-07：乙', '說明文字']));
  assert.equal(log.length, 2);
  assert.equal(log[0].ms, T('2026-12-08T01:30:00Z'));
  assert.equal(log[1].ms, T('2026-12-07T15:59:59.999Z'));
  assert.equal(exemptionReason('D-07 這次不需要換：理由很長的一句。後面'), '理由很長的一句');
  assert.equal(exemptionReason('D-07 這次不需要換'), null);
  assert.deepEqual(atlasRows(README([ROW('D-09', '#604、ADR-0009')]))[0].adrs, [9]);
});
