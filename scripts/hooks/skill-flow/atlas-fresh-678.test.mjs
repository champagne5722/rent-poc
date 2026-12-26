// #678 的測試：S2-02 高層設計圖比它依據的決定舊。接縫是 runCheck 的入口、runStopChecks 與 S1-06。
// 案例的出處：#678 的驗收條件。沒有真實案例，最接近的假操作是：依據的票有新的定案留言，圖沒有換，更新紀錄也沒有寫。
// GitHub 與 git 的查詢一律注入假的結果，不連線。紀錄寫進暫存目錄（SKILL_FLOW_LOG_DIR）。
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { extractProofActivities } from './activity.mjs';
import { atlasCommitsAt, createAtlasFreshCheck, createAtlasPublishCheck, exemptionReason, judgePublish, parseUpdateLog, atlasRows } from './atlas-fresh-checks.mjs';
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
const publishEv = () => ({ session_id: SID, hook_event_name: 'PreToolUse', tool_name: 'mcp__claude-artifacts__publish_files', tool_input: { files: [{ as: 'index.html', path: path.join(REPO, 'docs/km/dist/index.html') }] }, cwd: REPO });
const activity = (dir, kind, ts) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind, ...(ts ? { ts } : {}) });

const T = (s) => Date.parse(s);
const ROW = (id, basis, source = `docs/x/${id}`) => `| ${id} | 工作流程 | 標題 | 問題 | 定案 2026-12-06 | \`${source}\` | ${basis} |`;
const README = (rows, log = []) =>
  ['# 設計圖冊', '', '## 目錄', '', '| 編號 | 分類 | 標題 | 回答的問題 | 狀態 | 來源檔 | 依據 |', '| -- | -- | -- | -- | -- | -- | -- |', ...rows, '', '## 更新紀錄', '', ...log, ''].join('\n');
const PAGE = (ids, extra = '') => `<p class="jump"><a>需求（${ids.length} 張）</a></p>${ids.map((i) => `<span class="no">${i}</span>`).join('')}${extra}`;

// 假資料：D-07 的圖 2026-12-06 提交，依據 #604 的定案留言在 2026-12-07
const make = ({ readme, page, diagram = {}, tickets = {}, adrs = {}, folder = null, ancestors = [], matchesDev = true, digests = { built: 'same', source: 'same' }, unavailable = false } = {}) =>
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
      // ancestors：[提交, 它已經在哪個版本裡]
      isAncestor: (_c, sha, ref) => ancestors.some(([a, b]) => a === sha && b === ref),
      matchesDev: () => matchesDev,
      builtDigest: () => digests.built,
      sourceDigest: () => digests.source,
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

// ---------- #1688：發佈的對象是知識庫，只管這個對話自己提交、已經併入 dev 的圖冊改動 ----------
const MINE = 'a'.repeat(40);
const commitActivity = (dir, ts) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind: 'atlas-commit', sha: MINE, ms: T(ts), ts });
const publishActivity = (dir, dev) => appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind: 'atlas-publish', dev });
const oneRow = { readme: README([ROW('D-01', '#1')]), page: PAGE(['D-01']) };

test('#1688 自己提交的圖冊改動併入 dev 之後沒有發佈知識庫，結束回合被擋下，訊息要求先問使用者；發佈含這個提交的知識庫之後放行', async () => {
  const { dir, env } = setup();
  commitActivity(dir, '2026-12-08T05:00:00.000Z');
  const check = () => make({ ...oneRow, ancestors: [[MINE, 'origin/dev'], [MINE, 'new-dev']] });
  const blocked = await runCheck(check(), stopEv(), mapLog, { env });
  assert.equal(blocked.reason, 'not-published-after-commit');
  assert.match(blocked.message, /docs\/km\/README\.md/);
  assert.match(blocked.message, /先問使用者/);
  publishActivity(dir, 'old-dev');
  assert.equal((await runCheck(check(), stopEv(), mapLog, { env })).reason, 'not-published-after-commit', '提交之後發佈過，但那一版不含這個提交');
  publishActivity(dir, 'new-dev');
  assert.equal((await runCheck(check(), stopEv(), mapLog, { env })).action, 'allow');
});

test('#1688 誤擋：圖冊有新提交，但不是這個對話提交的，結束回合放行', async () => {
  const { dir, env } = setup();
  activity(dir, 'user-reply', '2026-12-08T00:00:00.000Z');
  const r = await runCheck(make({ ...oneRow, folder: T('2026-12-08T05:00:00Z') }), stopEv(), mapLog, { env });
  assert.equal(r.action, 'allow');
});

test('#1688 誤擋：自己提交的圖冊改動還沒併入 dev 時放行，下過合併指令（自動合併還在等檢查，或合併的是別的 PR）也一樣', async () => {
  const { dir, env } = setup();
  commitActivity(dir, '2026-12-08T05:00:00.000Z');
  activity(dir, 'pr-merge', '2026-12-08T05:30:00.000Z');
  assert.equal((await runCheck(make(oneRow), stopEv(), mapLog, { env })).action, 'allow');
});

test('#1688 judgePublish：只擋已併入而且沒發佈的提交', () => {
  assert.equal(judgePublish({}), null);
  assert.equal(judgePublish({ commits: [{ ms: 1, landed: false, published: false }, { ms: 2, landed: true, published: true }] }), null);
  assert.equal(judgePublish({ commits: [{ ms: 1, landed: true, published: false }, { ms: 2, landed: true, published: true }] }).reason, 'not-published-after-commit');
});

test('#1688 要發佈的知識庫用的圖冊和 dev 不同（有還沒併入的改動，或落後 dev），被擋下', async () => {
  const { env } = setup();
  const r = await runCheck(make({ ...oneRow, matchesDev: false }), publishEv(), mapBlock, { env });
  assert.equal(r.action, 'block');
  assert.equal(r.reason, 'atlas-not-on-dev');
});

test('#1688 要發佈的知識庫不是用目前的圖冊建的，被擋下；用目前的圖冊重建之後放行', async () => {
  const { env } = setup();
  const build = (built) => make({ ...oneRow, digests: { built, source: 'new' } });
  const blocked = await runCheck(build('old'), publishEv(), mapBlock, { env });
  assert.equal(blocked.action, 'block');
  assert.equal(blocked.reason, 'knowledge-base-build-outdated');
  assert.match(blocked.message, /npm run build/);
  assert.equal((await runCheck(build(null), publishEv(), mapBlock, { env })).action, 'block');
  assert.equal((await runCheck(build('new'), publishEv(), mapBlock, { env })).action, 'allow');
});

test('S2-02：查不到 GitHub 時放行並留 github-unavailable', async () => {
  const { dir, env } = setup();
  const r = await runCheck(make({ readme: STALE_README, page: PAGE(['D-07']), unavailable: true, diagram: stale.diagram }), stopEv(), mapLog, { env });
  assert.equal(r.action, 'note');
  assert.equal(r.reason, 'github-unavailable');
  assert.equal(readJsonl(decisionLogPath(dir, SID)).at(-1).reason, 'github-unavailable');
});

test('S2-02：子代理的結束回合與不是知識庫的工具呼叫不適用', async () => {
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

test('活動紀錄：發佈知識庫記 atlas-publish，發佈別的頁面不記', () => {
  assert.deepEqual(extractProofActivities(publishEv(), REAL_MAP, REPO).map((a) => a.kind), ['atlas-publish']);
  const other = { ...publishEv(), tool_input: { files: [{ as: 'index.html', path: '/tmp/some-other-page.html' }] } };
  assert.deepEqual(extractProofActivities(other, REAL_MAP, REPO), []);
});

// 暫存的 git repo。other 是另一個工作資料夾的位置，還沒建立
const tempRepo = () => {
  const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-flow-1688-')));
  const repo = path.join(base, 'repo');
  fs.mkdirSync(repo);
  const git = (...a) => {
    const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  return { repo, other: path.join(base, 'other'), git };
};

test('#1688 活動紀錄：自己提交圖冊改動記 atlas-commit；改別的檔、合併進來的圖冊改動、執行之前都不記', () => {
  const { repo, other, git } = tempRepo();
  const commit = (file, text) => {
    fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    fs.writeFileSync(path.join(repo, file), text);
    git('add', '.');
    git('commit', '-q', '-m', text);
  };
  const after = (command, hook = 'PostToolUse') => extractProofActivities({ session_id: SID, hook_event_name: hook, tool_name: 'Bash', tool_input: { command }, cwd: REPO }, REAL_MAP, REPO);
  git('init', '-q', '-b', 'dev');
  commit('README.md', 'base');
  assert.deepEqual(after(`git -C ${repo} commit -m x`), []);
  commit('docs/design-atlas/README.md', '自己改的');
  const own = after(`cd ${repo} && git commit -m x`);
  assert.deepEqual(own.map((a) => [a.kind, a.sha]), [['atlas-commit', git('rev-parse', 'HEAD')]]);
  assert.equal(own[0].ms, Number(git('log', '-1', '--format=%ct')) * 1000);
  assert.deepEqual(after(`git -C ${repo} commit -m x`, 'PreToolUse'), []);
  git('checkout', '-q', '-b', 'mine');
  commit('a.txt', '我的');
  // 別人在自己的工作資料夾提交，這裡只合併進來
  git('worktree', 'add', '-q', other, 'dev');
  fs.writeFileSync(path.join(other, 'docs/design-atlas/README.md'), '別人改的');
  git('-C', other, 'commit', '-q', '-am', '別人改的');
  git('merge', '-q', '--no-edit', 'dev');
  assert.equal(git('log', '-1', '--format=%s', 'dev'), '別人改的');
  assert.deepEqual(after(`git -C ${repo} commit --no-edit`), []);
});

test('#1688 活動紀錄：提交之後在同一個指令合併，仍記到自己的提交；發佈知識庫時記下建置它的工作資料夾的 origin/dev，只補送一張圖不記', () => {
  const { repo, git } = tempRepo();
  const write = (file, text) => (fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true }), fs.writeFileSync(path.join(repo, file), text));
  git('init', '-q', '-b', 'dev');
  write('.gitignore', 'dist\n');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('checkout', '-q', '-b', 'mine');
  write('docs/design-atlas/README.md', '自己改的');
  git('add', '.');
  git('commit', '-q', '-m', 'mine');
  const mine = git('rev-parse', 'HEAD');
  git('checkout', '-q', 'dev');
  write('b.txt', 'b');
  git('add', '.');
  git('commit', '-q', '-m', 'other');
  git('checkout', '-q', 'mine');
  git('merge', '-q', '--no-edit', 'dev');
  git('update-ref', 'refs/remotes/origin/dev', 'dev');
  const ev = (tool_name, tool_input) => ({ session_id: SID, hook_event_name: 'PostToolUse', tool_name, tool_input, cwd: repo });
  // reflog 由新到舊：合併、切換分支、別的分支的提交……count 給 2 才會讀到前一個分支的提交
  assert.ok(atlasCommitsAt(repo, 2).some((c) => c.sha === mine));
  // 以前留在這個資料夾的提交不算
  write('docs/design-atlas/README.md', '以前改的');
  git('add', '.');
  const old = new Date(Date.now() - 3600_000).toISOString();
  assert.equal(spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'old'], { cwd: repo, env: { ...process.env, GIT_COMMITTER_DATE: old } }).status, 0);
  assert.deepEqual(atlasCommitsAt(repo, 1), []);
  const publish = (...files) => extractProofActivities(ev('mcp__claude-artifacts__publish_files', { files: files.map((f) => ({ as: path.basename(f), path: path.join(repo, 'docs/km/dist', f) })) }), REAL_MAP, repo);
  write('docs/km/dist/index.html', '<html></html>');
  write('docs/km/dist/img/d-01.png', 'png');
  assert.deepEqual(publish('index.html', 'img/d-01.png'), [{ kind: 'atlas-publish', dev: git('rev-parse', 'dev') }]);
  assert.deepEqual(publish(''), [{ kind: 'atlas-publish', dev: git('rev-parse', 'dev') }]);
  assert.deepEqual(publish('img/d-01.png'), []);
});

test('#1688 發佈知識庫之前查 S1-09：讀建置它的工作資料夾的目錄，不是工具呼叫的資料夾', async () => {
  const { dir, env } = setup();
  appendRecord(loadLogPath(dir, SID), { ...baseRecord('activity', stopEv()), kind: 'decision-comment', issue: 900 });
  const { repo, git } = tempRepo();
  const other = path.join(repo, '.claude/worktrees/pub');
  git('init', '-q', '-b', 'dev');
  git('commit', '-q', '--allow-empty', '-m', 'base');
  git('worktree', 'add', '-q', '-b', 'pub', other);
  const page = path.join(other, 'docs/km/dist/index.html');
  fs.mkdirSync(path.dirname(page), { recursive: true });
  fs.writeFileSync(page, '<html></html>');
  const read = [];
  const check = createAtlasPublishCheck({
    fetchComments: () => [{ body: '【定案】\n圖的答案：畫，放圖冊。使用者原話：「畫，放圖冊」', createdAt: '2026-12-01T00:00:00Z' }],
    readAtlas: ({ cwd }) => (read.push(cwd), README([ROW('D-01', '#900')])),
  });
  // 工具呼叫的資料夾是主目錄，成品在另一個工作資料夾
  const event = { ...publishEv(), tool_input: { files: [{ as: 'index.html', path: page }] }, cwd: repo };
  assert.equal((await runCheck(check, event, { ...mapBlock, checks: { ...mapBlock.checks, 'S1-09': { status: 'block' } } }, { env })).action, 'allow');
  assert.deepEqual(read, [other]);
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
