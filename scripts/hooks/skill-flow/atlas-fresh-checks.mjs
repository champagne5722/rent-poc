// S2-02：高層設計圖比它依據的決定舊（#678，規格 #658「第二段：高層設計圖」）。
// 圖冊目錄每一列比兩個時間：圖的來源檔最後一次提交，與「依據」最後一次變更。
// 「依據」是票時取最後一則定案留言的時間。
// 只補記答案的留言不算（#658）。
// 「依據」是決策紀錄（ADR-nnnn）時，取那個檔最後一次提交的時間。
// 圖比依據舊時，更新紀錄必須有一筆「這次不需要換」：寫出圖的編號、依據與理由，而且比依據的變更新，理由還要顯示在頁面上。
// 另查三件事。
// 頁面的編號與張數和目錄一致（讀 index.html 比對）。
// 發佈知識庫之前，成品必須是用目前的圖冊建的，而且圖冊和 dev 一致（#1688）。
// 結束回合時，這個對話自己提交、已經併入 dev 的圖冊改動，必須已經發佈到知識庫（#1688）。
// 不依賴 Claude Code。檢查是 { id, evaluate }，交給 runCheck。時間與檔案的讀取可注入，測試不連線。
import { DIGEST_FILE, atlasDigest } from './atlas-digest.mjs';
import { git } from './gh-lib.mjs';
import fs from 'node:fs';
import path from 'node:path';
import { ATLAS_README, ghFetchComments, ghFetchCommentsMany, gitReadAtlas, isAnswerOnlyComment, isDecisionComment, judgeS109, parseAtlasDirectory, repoRoot } from './atlas-checks.mjs';
import { checkStatus } from './check-lib.mjs';
import { createCommentStore } from './comment-store.mjs';
import { buildRoot, classifyFile, collectPaths, defaultRepoRoots, fixedLocationIndex, isKnowledgeBasePath } from './diagram-source-checks.mjs';
import { capMessage } from './lib.mjs';

export const CHECK_ID = 'S2-02';
export const NO_CHANGE = '這次不需要換';
export const ATLAS_DIR = 'docs/design-atlas';
export const ATLAS_PAGE = 'docs/design-atlas/index.html';
const DEV_REF = 'origin/dev';
const RECENT_COMMIT_MS = 15 * 60 * 1000;
const REASON_MIN = 4;

/** 路徑最後一次提交的時間（毫秒）。沒有提交過時回傳 null。 */
export function gitCommitMs(root, paths) {
  const r = git(root, ['log', '-1', '--format=%ct', '--', ...paths]);
  if (r.error || r.status !== 0) throw new Error('git log 失敗');
  const s = r.stdout.trim();
  return s ? Number(s) * 1000 : null;
}

/** 解析目錄，每一列多帶依據的決策紀錄編號（ADR-0009 這種寫法）。 */
export function atlasRows(text) {
  const byId = new Map(parseAtlasDirectory(text).map((r) => [r.id, r]));
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^##\s*目錄\s*$/.test(l));
  const cells = (l) => l.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
  const out = [];
  let basisCol = -1;
  for (let i = start + 1; start >= 0 && i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) break;
    if (!lines[i].trim().startsWith('|')) continue;
    const c = cells(lines[i]);
    if (basisCol < 0) {
      basisCol = c.indexOf('依據');
      continue;
    }
    const row = byId.get(c[0]);
    if (!row) continue;
    const adrs = [...new Set([...(c[basisCol] ?? '').matchAll(/ADR-?0*(\d+)/gi)].map((m) => Number(m[1])))];
    out.push({ ...row, adrs });
  }
  return out;
}

const BULLET = /^\s*[-*]\s*(\d{4}-\d{2}-\d{2})(?:[ T](\d{2}:\d{2}))?\s*[:：]\s*(.*)$/;

/** 解析更新紀錄。回傳 [{ ms, text }]。只有日期時，當天算到 23:59:59（台北時間）。 */
export function parseUpdateLog(text) {
  const lines = String(text).split('\n');
  const start = lines.findIndex((l) => /^##\s*更新紀錄\s*$/.test(l));
  const out = [];
  for (let i = start + 1; start >= 0 && i < lines.length; i += 1) {
    if (/^##\s/.test(lines[i])) break;
    const m = lines[i].match(BULLET);
    if (!m) continue;
    const ms = Date.parse(m[2] ? `${m[1]}T${m[2]}:00+08:00` : `${m[1]}T23:59:59.999+08:00`);
    if (Number.isFinite(ms)) out.push({ ms, text: m[3] });
  }
  return out;
}

const flat = (s) => String(s).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/[`*\s]/g, '');
const itemLabel = (i) => (i.kind === 'ticket' ? `#${i.n}` : `ADR-${String(i.n).padStart(4, '0')}`);
const mentions = (text, i) => (i.kind === 'ticket' ? new RegExp(`#${i.n}(?!\\d)`).test(text) : new RegExp(`ADR-?0*${i.n}(?!\\d)`, 'i').test(text));
const hasId = (text, id) => new RegExp(`(?<![\\w-])${id.replace(/-/g, '\\-')}(?!\\d)`).test(text);

/** 一筆「這次不需要換」的理由。沒有寫理由時回傳 null。 */
export function exemptionReason(entryText) {
  const at = entryText.indexOf(NO_CHANGE);
  if (at < 0) return null;
  const rest = entryText.slice(at + NO_CHANGE.length).replace(/^[\s:：，,、。；;]+/, '');
  const reason = rest.split('。')[0].trim();
  return reason.replace(/[\s`*]/g, '').length >= REASON_MIN ? reason : null;
}

/**
 * 判斷。回傳問題清單 [{ reason, text }]，空陣列代表通過。
 * deps：diagramTime(source)、ticketTime(n)、adrTime(n)，回傳毫秒或 null，可以是 async。
 * onlyIds 是一組列編號時（#1346），只查這些列的過期與「這次不需要換」；頁面的編號與張數仍對照目錄的全部列。
 */
export async function judgeFreshness({ readme, page, deps, onlyIds = null }) {
  const rows = atlasRows(readme);
  const log = parseUpdateLog(readme);
  const problems = [];
  const reasonsOnPage = [];
  const checked = await Promise.all(
    rows.filter((r) => !onlyIds || onlyIds.has(r.id)).map(async (row) => {
      const dt = row.source ? await deps.diagramTime(row.source) : null;
      const items = [...row.basis.map((n) => ({ kind: 'ticket', n })), ...row.adrs.map((n) => ({ kind: 'adr', n }))];
      const times = await Promise.all(items.map(async (i) => ({ ...i, t: i.kind === 'ticket' ? await deps.ticketTime(i.n) : await deps.adrTime(i.n) })));
      return { row, dt, times: times.filter((x) => Number.isFinite(x.t)) };
    }),
  );
  for (const { row, dt, times } of checked) {
    if (dt === null || times.length === 0) continue;
    const latest = times.reduce((a, b) => (b.t > a.t ? b : a));
    if (dt >= latest.t) continue;
    const label = itemLabel(latest);
    const entry = log.find((e) => e.ms > latest.t && hasId(e.text, row.id) && mentions(e.text, latest) && exemptionReason(e.text));
    const when = new Date(latest.t).toISOString().slice(0, 10);
    if (!entry) {
      problems.push({
        reason: 'stale-no-exemption',
        text: `${row.id} 比依據 ${label} 舊（${label} 在 ${when} 有新的變更）。補法：換圖並重新發佈知識庫；不需要換時，在 docs/design-atlas/README.md 的更新紀錄加一筆，寫出「${row.id}」「${label}」「${NO_CHANGE}」與理由，日期不早於 ${when}，同一個理由也寫進 index.html。`,
      });
    } else reasonsOnPage.push({ row, label, reason: exemptionReason(entry.text) });
  }
  const pageText = flat(page);
  for (const { row, label, reason } of reasonsOnPage) {
    if (!pageText.includes(flat(reason))) {
      problems.push({ reason: 'exemption-not-on-page', text: `${row.id} 的「${NO_CHANGE}」理由（依據 ${label}）沒有顯示在 index.html 上。補法：把這句理由寫進頁面，使用者才看得到並能退回：${reason}` });
    }
  }
  const missing = rows.filter((r) => !hasId(page, r.id)).map((r) => r.id);
  if (missing.length > 0) problems.push({ reason: 'page-missing-ids', text: `index.html 沒有這幾個編號：${missing.join('、')}。補法：頁面的來源檔必須含目錄的每個編號。` });
  const counts = [...String(page).matchAll(/（(\d+)\s*張）/g)].map((m) => Number(m[1]));
  const sum = counts.reduce((a, b) => a + b, 0);
  if (counts.length === 0) problems.push({ reason: 'page-count-missing', text: `index.html 沒有寫張數（例如「（3 張）」）。補法：每一類寫出張數，總和必須等於目錄的列數 ${rows.length}。` });
  else if (sum !== rows.length) problems.push({ reason: 'page-count-mismatch', text: `index.html 寫的張數合計 ${sum}，目錄有 ${rows.length} 列。補法：改頁面的張數，或補齊目錄與頁面不一致的列。` });
  return problems;
}

/**
 * 結束回合時的發佈檢查（#1688）。
 * commits：這個對話自己提交的圖冊改動 [{ ms, landed, published }]。landed 是已經併入 dev，published 是已經含在這個對話發佈的知識庫裡。
 * 別的對話的提交不算。還沒併入 dev 的提交也不算，因為知識庫是公開的，只放定案的內容。
 */
export function judgePublish({ commits = [] }) {
  const pending = commits.filter((c) => c.landed && !c.published).map((c) => c.ms);
  if (pending.length === 0) return null;
  return {
    reason: 'not-published-after-commit',
    text: `這個對話改了圖冊（${ATLAS_DIR}，${new Date(Math.max(...pending)).toISOString()} 的提交），已經併入 dev，還沒有發佈到知識庫。補法：照 docs/km/README.md 的「建置與發佈」重新發佈知識庫。知識庫是公開的頁面：使用者還沒同意發佈時，先問使用者，不得自行發佈。`,
  };
}

/**
 * 這個對話提交過的圖冊改動，各自併入 dev 與發佈了沒有。只看 commit 在不在，不看時間：
 * 自動合併（gh pr merge --auto）下指令時還沒併入；提交之後也可能發佈過不含這個提交的知識庫。
 */
async function atlasCommitStates({ cwd, records, deps }) {
  const activities = records.filter((r) => r?.type === 'activity');
  const published = [...new Set(activities.filter((r) => r.kind === 'atlas-publish' && typeof r.dev === 'string').map((r) => r.dev))];
  const own = new Map(activities.filter((r) => r.kind === 'atlas-commit' && typeof r.sha === 'string' && Number.isFinite(r.ms)).map((r) => [r.sha, r.ms]));
  const within = async (sha, ref) => (await deps.isAncestor({ cwd }, sha, ref)) === true;
  return Promise.all([...own].map(async ([sha, ms]) => ({ ms, landed: await within(sha, DEV_REF), published: (await Promise.all(published.map((ref) => within(sha, ref)))).some(Boolean) })));
}

/**
 * 剛執行完的 git commit 有沒有改圖冊。dir 是提交的資料夾，count 是這個指令在那裡提交了幾次。回傳 [{ sha, ms }]。
 * 讀 reflog 裡「commit:」開頭的紀錄，所以同一個指令接著合併時仍找得到自己的提交，合併與拉進來的提交不算。
 * 只收最近 15 分鐘的提交：指令沒有東西可提交時（例如 git commit … || true），不會取到以前留在這個資料夾的提交。
 */
export function atlasCommitsAt(dir, count = 1) {
  const r = git(dir, ['log', '-g', `-${count + 10}`, '--format=%x00%H %ct %gs', '--name-only']);
  if (r.error || r.status !== 0) return [];
  const own = r.stdout.split('\0').map((block) => block.split('\n')).filter(([head]) => /^\S+ \d+ commit(?: \((?:amend|initial)\))?: /.test(head));
  return own.slice(0, count).flatMap(([head, ...files]) => {
    const [sha, seconds] = head.split(' ');
    const recent = Number(seconds) * 1000 >= Date.now() - RECENT_COMMIT_MS;
    return recent && files.some((f) => f.startsWith(`${ATLAS_DIR}/`)) ? [{ sha, ms: Number(seconds) * 1000 }] : [];
  });
}

// 最後一則定案留言的時間。skipAnswerOnly 為真時，略過只補記答案的留言。
function latestDecisionMs(comments, skipAnswerOnly) {
  const times = comments.filter((c) => isDecisionComment(c) && !(skipAnswerOnly && isAnswerOnlyComment(c))).map((c) => Date.parse(c.createdAt)).filter(Number.isFinite);
  return times.length ? Math.max(...times) : null;
}

/** 預設的讀取與查詢。 */
export function defaultFreshDeps({ fetchComments = ghFetchComments } = {}) {
  // fetchComments 要回傳留言陣列或 Promise；傳進共用快取的 get 時，同一張票在一次執行裡只查一次（#1346）
  const roots = new Map();
  const rootOf = (cwd) => (roots.has(cwd) ? roots.get(cwd) : roots.set(cwd, repoRoot(cwd)).get(cwd));
  return {
    readReadme: ({ cwd }) => fs.readFileSync(path.join(rootOf(cwd), ATLAS_README), 'utf8'),
    readPage: ({ cwd }) => fs.readFileSync(path.join(rootOf(cwd), ATLAS_PAGE), 'utf8'),
    diagramTime: ({ cwd }, source) => gitCommitMs(rootOf(cwd), ['html', 'svg', 'png'].map((e) => `${source}.${e}`)),
    adrTime: ({ cwd }, n) => gitCommitMs(rootOf(cwd), [`docs/adr/${String(n).padStart(4, '0')}-*`]),
    ticketTime: async ({ cwd }, n) => latestDecisionMs(await fetchComments(n, { cwd }), true),
    // 不略過補記留言的時間。只用來判斷略過有沒有改變結果。
    ticketTimeAll: async ({ cwd }, n) => latestDecisionMs(await fetchComments(n, { cwd }), false),
    folderTime: ({ cwd }) => gitCommitMs(rootOf(cwd), [ATLAS_DIR]),
    isAncestor: ({ cwd }, commit, ref) => git(rootOf(cwd), ['merge-base', '--is-ancestor', commit, ref]).status === 0,
    // 圖冊和 origin/dev 不同（結束碼 1）才算不一致。沒有 origin/dev 時查不到，放行
    matchesDev: ({ cwd }) => git(rootOf(cwd), ['diff', '--quiet', DEV_REF, '--', ATLAS_DIR]).status !== 1,
    sourceDigest: ({ cwd }) => atlasDigest(path.join(rootOf(cwd), ATLAS_DIR)),
    builtDigest: (_c, page) => {
      try {
        return JSON.parse(fs.readFileSync(path.join(path.dirname(page), DIGEST_FILE), 'utf8')).digest ?? null;
      } catch {
        return null; // 沒有這個檔：成品是舊的建置程式做的
      }
    },
  };
}

/**
 * 這次工具呼叫發佈的知識庫成品。不是在發佈知識庫時回傳 null。
 * page：成品的 index.html 路徑（docs/km/dist/ 底下的任何一個檔、整個資料夾，或內容和 index.html 完全相同的複本都認得）。
 * whole：發佈的檔含頁面本身或整個資料夾。只補送一張圖時是 false。
 */
export function knowledgeBasePublish(event, { roots, cwd = event?.cwd || process.cwd() } = {}) {
  const paths = collectPaths(event?.tool_input);
  if (paths.length === 0) return null;
  const rs = roots ?? defaultRepoRoots(cwd);
  let index = null;
  const getIndex = () => (index ??= fixedLocationIndex(rs));
  const isPage = (f) => /\.html?$/i.test(f);
  const hits = paths.filter((f) => isKnowledgeBasePath(f, rs, cwd) || (isPage(f) && classifyFile(f, { roots: rs, cwd, getIndex }).kind === 'km-page'));
  if (hits.length === 0) return null;
  const whole = hits.find((f) => isPage(f) || path.basename(f) === 'dist');
  const abs = path.resolve(cwd, whole ?? hits[0]);
  const dist = abs.match(/^(.*[\\/]docs[\\/]km[\\/]dist)(?:[\\/]|$)/)?.[1];
  return { page: dist ? path.join(dist, 'index.html') : abs, whole: Boolean(whole) };
}

/** 建置這份成品的工作資料夾目前的 origin/dev。發佈前的檢查確認過圖冊和它一致，所以它代表這次發佈的內容。查不到時回傳 null。 */
export function publishedDev(page, cwd) {
  const r = git(buildRoot(page, cwd), ['rev-parse', '--verify', '--quiet', DEV_REF]);
  return !r.error && r.status === 0 ? r.stdout.trim() : null;
}

/**
 * 查一次。phase 是 'publish'（發佈知識庫之前）或 'stop'（結束回合，另查發佈紀錄）。
 * records 是這個對話的紀錄（含活動 atlas-commit、atlas-publish）。builtPage 是要發佈的知識庫成品，有給時另查它是不是用目前的圖冊建的，而且圖冊和 dev 一致；這時 cwd 是建置它的工作資料夾。回傳 null（通過）或 { reason, message }。
 */
export async function evaluateFreshness({ cwd, phase, records = [], deps, head, onlyIds = null, builtPage = null }) {
  const at = (f) => (...a) => deps[f]({ cwd }, ...a);
  const readme = await deps.readReadme({ cwd });
  const page = await deps.readPage({ cwd });
  const problems = await judgeFreshness({ readme, page, deps: { diagramTime: at('diagramTime'), ticketTime: at('ticketTime'), adrTime: at('adrTime') }, onlyIds });
  if (phase === 'stop') {
    const p = judgePublish({ commits: await atlasCommitStates({ cwd, records, deps }) });
    if (p) problems.push(p);
  }
  if (builtPage && (await deps.matchesDev({ cwd })) !== true) {
    problems.push({ reason: 'atlas-not-on-dev', text: `要發佈的知識庫用的圖冊（${ATLAS_DIR}）和 origin/dev 不同。知識庫是公開的頁面，只放已經併入 dev 的內容。補法：先把圖冊的改動併入 dev，或把這個工作資料夾更新到最新的 dev，重新建置再發佈。` });
  }
  if (builtPage && (await deps.builtDigest({ cwd }, builtPage)) !== (await deps.sourceDigest({ cwd }))) {
    problems.push({ reason: 'knowledge-base-build-outdated', text: '要發佈的知識庫不是用目前的圖冊建的。補法：在 docs/km 重新執行 npm run build，再發佈 dist/ 的全部檔案。' });
  }
  if (problems.length === 0) return null;
  return { reason: problems[0].reason, message: capMessage([head, ...problems.map((p) => `- ${p.text}`)]) };
}

/**
 * 略過補記留言有沒有改變結果（#658）。
 * 不略過時圖會過期，略過時圖不過期，才回傳 true。
 * deps 沒有 ticketTimeAll 時回傳 false。
 */
export async function answerOnlySkipChangedResult({ cwd, deps }) {
  if (typeof deps.ticketTimeAll !== 'function') return false;
  const at = (f) => (...a) => deps[f]({ cwd }, ...a);
  const readme = await deps.readReadme({ cwd });
  const page = await deps.readPage({ cwd });
  const strict = await judgeFreshness({ readme, page, deps: { diagramTime: at('diagramTime'), ticketTime: at('ticketTimeAll'), adrTime: at('adrTime') } });
  return strict.some((p) => p.reason === 'stale-no-exemption');
}

/** 建 S2-02。deps 給測試注入。 */
export function createAtlasFreshCheck({ deps: injected, fetchComments = ghFetchComments, fetchManyComments = fetchComments === ghFetchComments ? ghFetchCommentsMany : undefined, store = createCommentStore({ fetchComments, fetchMany: fetchManyComments }) } = {}) {
  const defaults = defaultFreshDeps({ fetchComments: store.get });
  // 測試注入的 deps 只補 ticketTime（查票走共用快取），其餘照注入的，沒注入的 ticketTimeAll 維持沒有
  const deps = injected ? { ticketTime: defaults.ticketTime, ...injected } : defaults;
  const memo = new Map();
  const s202 = {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      const stop = event?.hook_event_name === 'Stop';
      if (stop && (event.agent_id || event.turn_end === false)) return { violation: false, reason: 'not-applicable' };
      const builtPage = stop ? null : (knowledgeBasePublish(event)?.page ?? null);
      if (!stop && !builtPage) return { violation: false, reason: 'not-applicable' };
      // 狀態是 block 時，結束回合的部分由 S1-06 的「高層設計圖」列查，這裡不重複擋
      if (stop && checkStatus(ctx?.map, CHECK_ID) === 'block') return { violation: false, reason: 'covered-by-s1-06' };
      const cwd = builtPage ? buildRoot(builtPage, event.cwd || process.cwd()) : event.cwd || process.cwd();
      const phase = stop ? 'stop' : 'publish';
      const head = stop ? '結束回合被擋下（S2-02，高層設計圖比依據舊）：' : '發佈被擋下（S2-02，高層設計圖比依據舊）：';
      const memoized = memoDeps(deps, memo);
      // 發佈與結束回合都查全部的列（#1346）：先用一次批次查詢取回全部依據的票
      await store.prefetch(atlasRows(await memoized.readReadme({ cwd })).flatMap((r) => r.basis), { cwd });
      const v = await evaluateFreshness({ cwd, phase, records: ctx?.records?.() ?? [], deps: memoized, head, builtPage });
      if (v) return { violation: true, ...v };
      // 略過補記留言才放行時，
      // 判斷紀錄留原因代號 answer-only-skipped。
      return { violation: false, reason: (await answerOnlySkipChangedResult({ cwd, deps: memoized })) ? 'answer-only-skipped' : 'atlas-fresh' };
    },
  };
  return { s202 };
}

// 同一組檢查內，同一張票與同一個路徑只查一次。試跑會對同一個 repo 狀態判斷上萬次。
function memoDeps(deps, memo) {
  const once = (name) => (ctx, ...a) => {
    const key = `${name}|${ctx.cwd}|${a.join(',')}`;
    if (!memo.has(key)) memo.set(key, Promise.resolve().then(() => deps[name](ctx, ...a)));
    return memo.get(key);
  };
  const memoized = { ...deps, readReadme: once('readReadme'), readPage: once('readPage'), diagramTime: once('diagramTime'), adrTime: once('adrTime'), ticketTime: once('ticketTime'), folderTime: once('folderTime') };
  if (typeof deps.ticketTimeAll === 'function') memoized.ticketTimeAll = once('ticketTimeAll');
  return memoized;
}

/**
 * 發佈知識庫之前查 S1-09（規格 S1-02 的最後一句）。
 * 這個對話送過定案留言的每一張票（活動 decision-comment 的票號），答「畫，放圖冊」時，圖冊目錄必須有一列的「依據」含它。
 * 檢查的編號是 S1-09，狀態用對照表 checks 的 S1-09。
 * fetchComments(number, { cwd })：票的留言，查不到丟 GithubUnavailable。readAtlas({ cwd, mode })：圖冊目錄全文。
 */
export function createAtlasPublishCheck({ fetchComments = ghFetchComments, fetchManyComments = fetchComments === ghFetchComments ? ghFetchCommentsMany : undefined, readAtlas = gitReadAtlas, store = createCommentStore({ fetchComments, fetchMany: fetchManyComments }) } = {}) {
  return {
    id: 'S1-09',
    evaluate: async (event, ctx) => {
      const kb = knowledgeBasePublish(event);
      if (!kb) return { violation: false, reason: 'not-applicable' };
      const tickets = [...new Set((ctx?.records?.() ?? []).filter((r) => r?.type === 'activity' && r.kind === 'decision-comment' && Number.isInteger(r.issue)).map((r) => r.issue))];
      if (tickets.length === 0) return { violation: false, reason: 'no-decision-ticket' };
      const cwd = buildRoot(kb.page, event.cwd || process.cwd());
      await store.prefetch(tickets, { cwd });
      for (const n of tickets) {
        const v = judgeS109(n, await store.get(n, { cwd }), () => readAtlas({ cwd, mode: 'current' }), { head: `發佈被擋下（S1-09）：#${n}` });
        if (v.violation) return v;
      }
      return { violation: false, reason: 'in-atlas-or-not-atlas-answer' };
    },
  };
}
