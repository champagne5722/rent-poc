// S1-02：交給使用者的圖必須在三個固定位置，並對得到票（#667，規格 #658「第一段」）。
// 套用在對照表「輸出工具」表上有 `checks: ["S1-02"]` 的工具：送檔、發佈頁面、對話內的示意。
// 三個固定位置如下。
//   設計圖冊：docs/design-atlas/diagrams/。
//   草案圖：docs/diagrams/drafts/<票號>/。
//   不放圖冊的定案圖：docs/diagrams/decided/<票號>/。
// 圖冊只在知識庫發佈（#1688）：發佈知識庫（docs/km/dist/index.html）之前，目錄每一列必須對得到「畫，放圖冊」的答案（S1-10 的判斷）。
// 圖冊的頁面來源檔（docs/design-atlas/index.html）只給知識庫的建置讀，直接交付或發佈會被擋下。
// 不依賴 Claude Code。檢查是 { id, evaluate }，交給 runCheck。GitHub 查詢與目錄讀取可注入，測試不連線。
import fs from 'node:fs';
import crypto from 'node:crypto';
import path from 'node:path';
import { answerOf, atlasRowProblems, parseAtlasDirectory, ghFetchComments, ghFetchCommentsMany, ATLAS_README } from './atlas-checks.mjs';
import { createCommentStore } from './comment-store.mjs';
import { ghIssueExists, git } from './gh-lib.mjs';

export const CHECK_ID = 'S1-02';
/**
 * 算設計圖的檔有兩種。
 * 一是副檔名為 .drawio、.excalidraw、.mmd 的檔。
 * 二是副檔名為 .html、.svg、.png、.pdf，而且路徑含 diagram、atlas 或 ticket-<票號>-options（不分大小寫）的檔。
 * 其他檔（畫面截圖、原型、報告圖）只記錄。試跑 83 筆多數是這類誤擋，主控判斷後收窄。
 */
export const isDesignDiagram = (p) => /\.(drawio|excalidraw|mmd)$/i.test(p) || (/\.(html?|svg|png|pdf)$/i.test(p) && /diagram|atlas|ticket-\d+-options/i.test(p));
const KM_DIST = 'docs/km/dist/';
const MANUAL = /^docs\/manual\//;
const PATH_KEYS = ['file_path', 'filePath', 'path', 'paths', 'file', 'files'];

/** 從工具輸入收集檔案路徑。內文（content）不算路徑。 */
export function collectPaths(input) {
  const out = [];
  const add = (v) => {
    if (typeof v === 'string') out.push(v);
    else if (Array.isArray(v)) v.forEach(add);
    else if (v && typeof v === 'object') for (const k of ['path', 'file_path', 'filePath']) if (typeof v[k] === 'string') out.push(v[k]);
  };
  if (input && typeof input === 'object') for (const k of PATH_KEYS) add(input[k]);
  return out;
}

/** 分類相對於 repo 根目錄的路徑。kind：atlas、atlas-page（圖冊的頁面來源檔）、km-page（知識庫的成品，含整個資料夾）、draft、decided、bad-folder、outside。 */
export function classifyPath(rel) {
  const p = String(rel).replace(/\\/g, '/');
  if (p === 'docs/design-atlas/index.html') return { kind: 'atlas-page' };
  if (/^docs\/km\/dist(?:\/|$)/.test(p)) return { kind: 'km-page' };
  const atlas = p.match(/^docs\/design-atlas\/diagrams\/([^/]+?)\.[A-Za-z0-9]+$/);
  if (atlas) return { kind: 'atlas', source: `docs/design-atlas/diagrams/${atlas[1]}` };
  const folder = p.match(/^docs\/diagrams\/(drafts|decided)\/([^/]+)\/[^/]+/);
  if (folder) {
    if (!/^\d+$/.test(folder[2])) return { kind: 'bad-folder', place: folder[1] };
    return { kind: folder[1] === 'drafts' ? 'draft' : 'decided', ticket: Number(folder[2]) };
  }
  return { kind: 'outside' };
}

/** 預設的 repo 根目錄：目前工作目錄的 git 根，加上主 checkout（worktree 的圖路徑常指向主 checkout）。 */
export function defaultRepoRoots(cwd) {
  const roots = [];
  const top = git(cwd, ['rev-parse', '--show-toplevel']);
  if (!top.error && top.status === 0) roots.push(top.stdout.trim());
  const common = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']);
  if (!common.error && common.status === 0) roots.push(path.dirname(common.stdout.trim()));
  return roots.length ? roots : [cwd];
}

/** 轉成相對於 repo 根目錄的路徑。在所有根目錄之外時回傳 null。worktree 的路徑換算成主目錄裡的同一個檔。 */
export function toRepoRelative(p, roots, cwd) {
  const abs = path.resolve(cwd, p);
  for (const root of roots) {
    const rel = path.relative(root, abs);
    if (rel && !rel.startsWith('..') && !path.isAbsolute(rel)) return rel.replace(/^\.claude\/worktrees\/[^/]+\//, '');
  }
  return null;
}

const sha = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');

/**
 * 三個位置裡所有檔的內容指紋：指紋 -> 相對路徑。發佈前可能先複製到暫存資料夾，
 * 位置以外的檔內容（位元組）和三個位置裡某個檔完全相同時，當成那個檔判斷（#667）。
 * 另收知識庫的頁面 docs/km/dist/index.html（#1688）；dist 的其他檔不收，否則 dist 裡的舊圖會讓位置以外的複本放行。
 */
export function fixedLocationIndex(roots) {
  const index = new Map();
  const walk = (root, rel) => {
    let entries;
    try {
      entries = fs.readdirSync(path.join(root, rel), { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const r = `${rel}/${e.name}`;
      if (e.isDirectory()) walk(root, r);
      else if (e.isFile() && classifyPath(r).kind !== 'outside' && (!r.startsWith(KM_DIST) || r === `${KM_DIST}index.html`)) {
        try {
          const h = sha(path.join(root, r));
          if (!index.has(h)) index.set(h, r);
        } catch {
          // 讀不到就略過
        }
      }
    }
  };
  for (const root of roots) for (const dir of ['docs/design-atlas', 'docs/diagrams/drafts', 'docs/diagrams/decided', 'docs/km/dist']) walk(root, dir);
  return index;
}

/**
 * 分類一個檔。在三個位置以外、但內容和位置裡某個檔完全相同時，當成那個檔（#667）。
 * getIndex() 回傳 fixedLocationIndex 的結果，需要時才呼叫。
 */
export function classifyFile(file, { roots, cwd, getIndex }) {
  const rel = toRepoRelative(file, roots, cwd);
  const c = rel === null ? { kind: 'outside' } : classifyPath(rel);
  if (c.kind !== 'outside') return c;
  try {
    const original = getIndex().get(sha(path.resolve(cwd, file)));
    return original ? classifyPath(original) : c;
  } catch {
    // 檔案不存在或讀不到：照位置以外處理
    return c;
  }
}

/** 知識庫成品資料夾（docs/km/dist）或它底下的檔。只看路徑，不讀內容。 */
export function isKnowledgeBasePath(file, roots, cwd) {
  const rel = toRepoRelative(file, roots, cwd);
  return rel !== null && classifyPath(rel).kind === 'km-page';
}

/** 建置這份成品的工作資料夾。成品是複製到 repo 以外的複本時，用工具呼叫的資料夾。 */
export function buildRoot(page, cwd) {
  const top = git(path.dirname(page), ['rev-parse', '--show-toplevel']);
  return !top.error && top.status === 0 ? top.stdout.trim() : cwd;
}

/** 頁面的檔：圖冊的頁面來源檔與知識庫的成品。路徑不含 diagram 或 atlas 時也要認得。 */
const PAGE_KINDS = ['atlas-page', 'km-page'];

const LOCATIONS = [
  '補法：把圖的來源檔與匯出檔放進下面三個位置之一，再重新交付。',
  '- 草案圖：docs/diagrams/drafts/<票號>/，票號的票必須存在。',
  '- 不放圖冊的定案圖：docs/diagrams/decided/<票號>/，那張票必須有以【定案】開頭的留言。',
  '- 設計圖冊：docs/design-atlas/diagrams/，目錄（docs/design-atlas/README.md）必須有一列，「依據」不是空的。',
];

/**
 * 建 S1-02。fetchComments(number, { cwd })、ticketExists(number, { cwd })：查不到丟 GithubUnavailable。
 * readAtlas({ cwd })：回傳目前的圖冊目錄全文。repoRoots：repo 根目錄的清單，預設由 cwd 推出。
 */
export function createDiagramSourceCheck({ fetchComments = ghFetchComments, fetchManyComments = fetchComments === ghFetchComments ? ghFetchCommentsMany : undefined, ticketExists = ghIssueExists, readAtlas, repoRoots, store = createCommentStore({ fetchComments, fetchMany: fetchManyComments }) } = {}) {
  const readCatalog = readAtlas ?? (({ cwd }) => fs.readFileSync(path.join(defaultRepoRoots(cwd)[0], ATLAS_README), 'utf8'));
  const evaluate = async (event, ctx) => {
    const cwd = event?.cwd || process.cwd();
    const tool = String(event?.tool_name ?? '');
    const all = collectPaths(event?.tool_input);
    if (all.length === 0) return { violation: false, reason: /show_widget$/.test(tool) ? 'in-chat-sketch' : 'no-diagram-file' };
    const roots = repoRoots ?? defaultRepoRoots(cwd);
    const comments = (n) => store.get(n, { cwd });
    let index = null;
    let kmChecked = false;
    let last = { violation: false, reason: 'not-a-design-diagram' };
    for (const file of all) {
      const rel = toRepoRelative(file, roots, cwd);
      if (rel !== null && MANUAL.test(rel)) {
        last = { violation: false, reason: 'manual-diagram-record-only' };
        continue;
      }
      if (!isDesignDiagram(file) && !/\.html?$/i.test(file) && !isKnowledgeBasePath(file, roots, cwd)) continue;
      const c = classifyFile(file, { roots, cwd, getIndex: () => (index ??= fixedLocationIndex(roots)) });
      if (!isDesignDiagram(file) && !PAGE_KINDS.includes(c.kind)) continue;
      // 一次發佈有很多個知識庫的檔，目錄只查一次，讀建置它的工作資料夾的目錄
      const km = c.kind === 'km-page';
      if (km && kmChecked) continue;
      kmChecked ||= km;
      last = await judge(c, { cwd: km ? buildRoot(path.resolve(cwd, file), cwd) : cwd, comments, prefetch: (ns) => store.prefetch(ns, { cwd }), ticketExists, readCatalog, event, map: ctx?.map });
      if (last.violation) return last;
    }
    return last;
  };
  return { id: CHECK_ID, evaluate };
}

async function judge(c, { cwd, comments, prefetch, ticketExists, readCatalog, event, map }) {
  const fail = (reason, head, ...rest) => ({ violation: true, reason, message: [`交付被擋下（S1-02）：${head}`, ...rest].join('\n') });
  switch (c.kind) {
    case 'outside':
      return fail('outside-fixed-locations', '圖的來源檔不在三個固定位置，或不在這個 repo 裡。', ...LOCATIONS);
    case 'bad-folder':
      return fail('folder-not-ticket', `docs/diagrams/${c.place}/ 底下的資料夾名稱必須是票號（純數字）。`, ...LOCATIONS);
    case 'draft':
      if (await ticketExists(c.ticket, { cwd })) return { violation: false, reason: 'draft-ticket-found' };
      return fail('draft-ticket-not-found', `草案圖的資料夾名稱是 #${c.ticket}，但查不到這張票。`, `補法：把資料夾改成真實的票號，或先建 #${c.ticket} 這張票。`, ...LOCATIONS.slice(1, 2));
    case 'decided': {
      if (!(await ticketExists(c.ticket, { cwd }))) return fail('decided-ticket-not-found', `定案圖的資料夾名稱是 #${c.ticket}，但查不到這張票。`, '補法：把資料夾改成真實的票號。');
      if (answerOf(await comments(c.ticket)).decisions > 0) return { violation: false, reason: 'decided-comment-found' };
      return fail('decided-no-decision-comment', `#${c.ticket} 沒有以【定案】開頭的留言。`, `補法：先請使用者確認，再在 #${c.ticket} 補一則以【定案】開頭的留言。使用者還沒定案時，把圖搬到 docs/diagrams/drafts/${c.ticket}/。`);
    }
    case 'atlas': {
      const rows = parseAtlasDirectory(await readCatalog({ cwd, event }));
      const row = rows.find((r) => r.source === c.source);
      if (!row) return fail('not-in-atlas-directory', `${c.source} 不在設計圖冊的目錄。`, '補法：照 docs/design-atlas/README.md 的規則 6，在目錄加一列，來源檔寫這個路徑，依據寫票號，併入 dev 之後重新發佈知識庫。');
      if (row.basis.length === 0) return fail('atlas-row-without-basis', `目錄的 ${row.id} 沒有「依據」。`, '補法：在目錄把這一列的「依據」寫成票號（例如 #624）。');
      return { violation: false, reason: 'atlas-row-found' };
    }
    case 'atlas-page':
      return fail('standalone-atlas-page', '設計圖冊只在知識庫看，不另外交付或發佈圖冊的頁面。', '補法：照 docs/km/README.md 的「建置與發佈」建置知識庫，發佈 docs/km/dist/。知識庫是公開的頁面，發佈前先取得使用者同意。');
    case 'km-page': {
      const text = await readCatalog({ cwd, event });
      // 逐張查會用完時間總額，後面的 S2-02 與 S1-09 跟著放行；先用一次批次查詢取回全部依據的票（#1346）
      const legacy = new Set(map?.atlasLegacy?.ids ?? []);
      await prefetch(parseAtlasDirectory(text).filter((r) => !legacy.has(r.id)).flatMap((r) => r.basis));
      const bad = await atlasRowProblems(text, map ?? null, (n) => comments(n));
      if (bad.length === 0) return { violation: false, reason: 'km-page-rows-valid' };
      const list = bad.map(({ row }) => `${row.id}（依據：${row.basis.map((n) => `#${n}`).join('、') || '空'}）`).join('、');
      return fail('km-page-rows-invalid', `發佈知識庫之前，圖冊目錄的這幾列對不到「畫，放圖冊」的答案（S1-10 的判斷）：${list}。`, '補法：在依據的票補一則以【定案】開頭的留言，寫「圖的答案：畫，放圖冊。使用者原話：「…」」，或從目錄拿掉那一列。');
    }
    default:
      return { violation: false, reason: 'no-diagram-file' };
  }
}
