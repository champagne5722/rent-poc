// 完成檢查表（#307）：工人回報完成時，檢查它的產出物。
// 輸入：skill 名稱、工人的報告、來源 issue 編號、讀 issue 的函式。
// 輸出：{ ok, missing }。missing 是缺少項目的文字清單。
// 涵蓋 to-spec、to-tickets（#307）與 wayfinder、implement、pr、retro（#308）。
// 要加別的 skill 時，在 CHECKLISTS 加一項。每一項寫明：kind（產出物的種類）、requires（必須呼叫過的巢狀 skill）、依據的 SKILL.md 段落。
//
// 讀 GitHub 的函式是縫（seam）：測試換成假的，正式執行用 fetchIssueWithGh、fetchPrWithGh、fetchCommentsWithGh。
// fetchIssue(repo, number) 回傳 { number, body, state: 'OPEN'|'CLOSED', labels: string[], parent: number|null, blockedBy: number[], blocking: number[] }。
// fetchPr(repo, number) 回傳 { number, body }。fetchComments(repo, number) 回傳留言本文的字串陣列。
// 讀不到（gh 失敗、逾時、不存在）時回傳 null，checkCompletion 會丟出 Error。
// toolRuns、root、fileExists、readFile 只有 diagram-design 用（#384）：檢查腳本的執行紀錄、repo 根目錄、讀檔函式。
// loaded 是這個工人載入過的 skill 名稱（Set 或陣列），由呼叫端從載入紀錄取得。
// 呼叫端（completion-gate）接住這個 Error 並放行，因為讀不到不等於產出物有缺。
import { basisLine, parseBasis } from './basis-line-parse.mjs';
import { REPO, runGh } from './gh-lib.mjs';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ERROR_LOG, NO_NEW_ERROR, entryOf, parseErrorLog, pointsTo } from './error-log-checks.mjs';

export const DEFAULT_REPO = REPO;

export const SPEC_SECTIONS = [
  'Problem Statement',
  'Solution',
  'User Stories',
  'Implementation Decisions',
  'Testing Decisions',
  'Out of Scope',
  'Further Notes',
];

// wayfinder 的地圖本文章節，依 wayfinder SKILL.md「The map body」。
export const MAP_SECTIONS = ['Destination', 'Notes', 'Decisions so far', 'Not yet specified', 'Out of scope'];
// wayfinder 的票類型標籤，依 wayfinder SKILL.md「Tickets」。
export const WAYFINDER_TYPES = ['research', 'prototype', 'grilling', 'task'];
// pr 的本文章節，依 pr SKILL.md 的範本。
export const PR_SECTIONS = ['Summary', 'Evidence', 'Merge Danger'];
// 驗收條件對照不在 Matt 的 skill 內，是這個 repo 的規則（docs/agents/implementing.md「回報前」第 3 點）。
export const PR_ACCEPTANCE_SECTION = '驗收條件對照';
// retro 的七個改善類別，依 retro SKILL.md 步驟 3。
export const RETRO_CATEGORIES = [
  'Navigation',
  'Automated checks',
  'Coding standards',
  'Global AGENTS.md',
  'Tool economy',
  'No-ops',
  'Information access',
];

// 判斷一張票是不是地圖或規格。完成檢查表與派工前置檢查（#574、#575）共用這一處，不另立標準。
// 地圖：帶 wayfinder:map 標籤。規格：有 SPEC_SECTIONS 的全部章節，而且帶 ready-for-agent 標籤（checkSpecIssue 的標準）。
export const MAP_LABEL = 'wayfinder:map';
export const isMapIssue = (issue) => Array.isArray(issue?.labels) && issue.labels.includes(MAP_LABEL);
export const isSpecIssue = (issue) => Boolean(issue) && checkSpecIssue({ number: issue.number, body: issue.body ?? '', labels: issue.labels ?? [] }).length === 0;

// wayfinder SKILL.md「Chart the map」步驟 1：立地圖前，必須用 grilling（或包裝它的 grill-with-docs）與 domain-modeling。
// 完成檢查表的 wayfinder 項目與建地圖 issue 前的檢查（#575）共用這一處。any 是任一個就算。
export const WAYFINDER_PREREQS = [
  { any: ['grilling', 'grill-with-docs'], role: '步驟 1：逐題定案這張地圖的目的地' },
  { any: ['domain-modeling'], role: '步驟 1：整理這張地圖用到的領域用詞' },
];

// kind：issues（issue 的結構）、wayfinder（地圖與子 issue）、pr（PR 本文）、comment（票上的留言）、none（沒有可查的產出物，只查巢狀 skill）。
// requires：必須呼叫過的巢狀 skill。可以是函式，輸入已讀到的 issue 陣列，輸出 skill 名稱陣列。
export const CHECKLISTS = {
  'to-spec': { artifact: 'spec issue', kind: 'issues', requires: [] },
  'to-tickets': { artifact: 'ticket issue', kind: 'issues', requires: [] },
  // wayfinder SKILL.md「Chart the map」步驟 1：Skill tool 呼叫 grilling 與 domain-modeling。
  // 「Work through the map」改成依票類型決定，查不出來，所以只要有票已關閉就不要求。
  wayfinder: {
    artifact: '地圖 issue 與子 issue',
    kind: 'wayfinder',
    requires: (issues) =>
      issues.some((i) => i.state === 'CLOSED' && !i.labels.includes('wayfinder:map')) ? [] : WAYFINDER_PREREQS.map((g) => g.any),
  },
  // implement SKILL.md：「Call the Skill tool with "tdd"」與完成後「call the Skill tool with "code-review"」。
  // #454 起另查三件事：跑過測試且最後一次通過、被指派 tdd 時先失敗後通過、已開 PR 且開之前載入過 pr。
  implement: { artifact: 'PR', kind: 'implement', requires: ['tdd', 'code-review'] },
  pr: { artifact: 'PR', kind: 'pr', requires: [] },
  // retro SKILL.md 步驟 1：「Call the Skill tool with writing-for-agents」。結論寫在票上的留言是 #298 的規定。
  retro: { artifact: '票上的留言', kind: 'comment', requires: ['writing-for-agents'] },
  // diagram-design（#384）：skill 規定的自我檢查與幾何檢查必須執行過，報告必須寫出來源檔與匯出檔，手冊的圖必須用品牌設定檔的顏色。
  // 執行過與否看 tool-run-recorder 寫的紀錄，不採用工人的自述。
  'diagram-design': { artifact: '圖的來源檔與匯出檔', kind: 'diagram', requires: ['diagram-design'] },
};

// diagram-design 的檢查腳本，與報告缺少時要寫出的名稱。
export const DIAGRAM_CHECKS = [
  { kind: 'self-check', label: '自我檢查（self_check.py）' },
  { kind: 'geometry', label: '幾何檢查（verify_geometry.py）' },
];
export const BRAND_PROFILE_PATH = 'docs/agents/diagram-design/rent-cloud-admin.md';
// 手冊的圖至少要出現品牌設定檔的幾種顏色，才算套用了它。
export const BRAND_MIN_COLORS = 3;

// 報告寫「沒有畫圖：理由」時（#658），
// 不做 diagram-design 的完成檢查。
// 理由至少 4 個字。
export const NO_DIAGRAM_RE = /沒有畫圖\s*[：:]\s*\S{4,}/;

// 報告寫明沒有可測試的變更與理由時，不查測試（#454）。理由至少 4 個字。
export const NO_TESTABLE_RE = /沒有可測試的變更\s*[：:，,（(]?\s*\S{4,}/;

// 報告的「產出物：」行（#658）。取編號與判斷有沒有這一行共用。
const OUTPUT_LINE_RE = /^\s*[-*]?\s*產出物\s*[:：]/;

// 範圍「#A 到 #B」接受的連接詞（#658）。README 的票號寫法逐字列出同一份。
export const RANGE_CONNECTORS = ['到', '至', '~', '～', '-', '–', '—'];
const RANGE_RE = new RegExp(`#(\\d+)\\s*(?:${RANGE_CONNECTORS.map((c) => c.replace(/[-\\^$*+?.()|[\]{}]/g, '\\$&')).join('|')})\\s*#?(\\d+)\\b`, 'g');
// 一個範圍最多展開幾張票。
const RANGE_MAX = 500;

/**
 * implement 的檢查（#454）。runs 是這個工人的執行紀錄（kind、scope、ok、ts），由舊到新。loadTimes 是各 skill 第一次載入的時間。
 * 回傳 { missing, notes }。notes 是放行但要記錄的事。
 */
export async function checkImplement({ skills, report, source, repo, fetchPrState, runs, loadTimes }) {
  const missing = [];
  const notes = [];
  const tests = runs.filter((r) => r.kind === 'test');
  if (NO_TESTABLE_RE.test(String(report ?? ''))) {
    notes.push('no-testable-change');
  } else {
    if (tests.length === 0) {
      missing.push('沒有執行過測試。先寫測試並單獨執行它，回報前在前景執行一次 `npm run verify`（背景執行的不算）。verify 印出沒有相關的測試時不算跑過測試。票只改文件時，在回報寫「沒有可測試的變更：<理由>」');
    } else if (tests[tests.length - 1].ok === false) {
      missing.push('最後一次測試沒有通過。修正後重新執行測試');
    }
    if ((skills ?? []).includes('tdd')) {
      const red = tests.findIndex((r) => r.ok === false);
      const redThenGreen = red >= 0 && tests.slice(red + 1).some((r) => r.ok === true);
      if (!redThenGreen) {
        missing.push('查不到「先有一次失敗的測試執行，之後有一次通過」。先寫會失敗的測試並執行它，再寫程式讓它通過，並再執行一次');
      }
    }
  }

  const numbers = extractIssueNumbers(report, source);
  if (numbers.length === 0) {
    missing.push('報告沒有寫出 PR 的編號（寫成「產出物：#編號」）。用 `pr` skill 開 PR 後再回報');
  } else {
    // 每個編號的狀態是 pr、issue、missing（GitHub 上沒有這個編號）或 error（查詢本身出錯）。
    const states = [];
    for (const n of numbers) states.push({ n, state: await fetchPrState(repo, n) });
    if (!states.some((x) => x.state === 'pr')) {
      // 查詢出錯不等於沒開 PR。丟出 Error，由 decide 放行並留紀錄。
      const failed = states.find((x) => x.state === 'error');
      if (failed) throw new Error(`讀不到 PR #${failed.n}`);
      const gone = states.filter((x) => x.state === 'missing').map((x) => `#${x.n}`);
      const issues = states.filter((x) => x.state === 'issue').map((x) => `#${x.n}`);
      if (gone.length) missing.push(`報告寫的 PR 不存在：${gone.join('、')}。確認編號後重新回報`);
      if (issues.length) missing.push(`報告寫的編號 ${issues.join('、')} 是 issue，不是 PR。開 PR 後再回報`);
    }
  }
  const loadedAt = loadTimes?.pr;
  if (!loadedAt) {
    missing.push('開 PR 前沒有載入過 skill「pr」（用 Skill 工具載入，或讀它的 SKILL.md）');
  } else {
    const created = runs.find((r) => r.kind === 'pr-create' && r.ok !== false);
    if (created && created.ts && created.ts < loadedAt) missing.push('載入 skill「pr」的時間晚於開 PR。開 PR 前必須先載入它');
  }
  return { missing, notes };
}

/** 這個 skill 有沒有完成檢查表。 */
export function hasChecklist(skill) {
  return Object.hasOwn(CHECKLISTS, skill);
}

/**
 * 從報告找出產出物的 issue 編號。
 * 報告有「產出物：」行時，只取所有這類行，不看全文。
 * 沒有這類行時取全文。
 * 認得 #N、issues/N、pull/N 與範圍「#A 到 #B」。
 * 範圍的連接詞見 RANGE_CONNECTORS。
 * 回傳去重、由小到大排列的編號，不含 source。
 */
export function extractIssueNumbers(report, source = null) {
  const text = String(report ?? '');
  const outputLines = text.split('\n').filter((l) => OUTPUT_LINE_RE.test(l));
  const numbersIn = (scope) => {
    const found = new Set();
    for (const m of scope.matchAll(/(?:#|issues\/|pull\/)(\d+)\b/g)) found.add(Number(m[1]));
    // 範圍展開成每個編號。
    // 反向的範圍不展開。
    // 超過 RANGE_MAX 張的範圍也不展開。
    for (const m of scope.matchAll(RANGE_RE)) {
      const first = Number(m[1]);
      const last = Number(m[2]);
      if (last > first && last - first < RANGE_MAX) for (let n = first; n <= last; n++) found.add(n);
    }
    if (source != null) found.delete(Number(source));
    return [...found].sort((x, y) => x - y);
  };
  // 有「產出物：」行時，只取這些行，不看全文。
  // 扣掉來源後沒有編號，就回傳空陣列。
  return numbersIn(outputLines.length ? outputLines.join('\n') : text);
}

export function checkSpecIssue(issue) {
  const missing = [];
  const headings = new Set([...(issue.body ?? '').matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => m[1].trim()));
  for (const section of SPEC_SECTIONS) {
    if (!headings.has(section)) missing.push(`#${issue.number} 缺少章節「${section}」`);
  }
  if (!issue.labels.includes('ready-for-agent')) {
    missing.push(`#${issue.number} 缺少標籤 ready-for-agent`);
  }
  return missing;
}

function headingsOf(body) {
  return new Set([...(body ?? '').matchAll(/^#{1,6}\s+(.+?)\s*$/gm)].map((m) => m[1].trim()));
}

function checkWayfinderIssues(issues) {
  const missing = [];
  const maps = issues.filter((i) => i.labels.includes('wayfinder:map'));
  if (maps.length !== 1) {
    missing.push(maps.length === 0 ? '產出物裡沒有帶標籤 wayfinder:map 的地圖 issue' : `產出物裡有 ${maps.length} 個帶標籤 wayfinder:map 的 issue，只能有一個`);
    return missing;
  }
  const [map] = maps;
  const headings = headingsOf(map.body);
  for (const section of MAP_SECTIONS) {
    if (!headings.has(section)) missing.push(`地圖 #${map.number} 缺少章節「${section}」`);
  }
  // wayfinder SKILL.md：地圖與票只帶 wayfinder: 標籤，不帶 ready-for-agent 這類分流標籤。
  for (const issue of issues) {
    const extra = issue.labels.filter((l) => !l.startsWith('wayfinder:'));
    if (extra.length > 0) missing.push(`#${issue.number} 帶有 wayfinder: 以外的標籤：${extra.join('、')}`);
  }
  for (const t of issues.filter((i) => i !== map)) {
    if (t.parent !== map.number) missing.push(`#${t.number} 不是地圖 #${map.number} 的子 issue`);
    const types = t.labels.filter((l) => WAYFINDER_TYPES.map((x) => `wayfinder:${x}`).includes(l));
    if (types.length !== 1) missing.push(`#${t.number} 必須帶一個 wayfinder:<type> 標籤（${WAYFINDER_TYPES.join('、')}）`);
    if (!headingsOf(t.body).has('Question')) missing.push(`#${t.number} 缺少章節「Question」`);
  }
  return missing;
}

function checkPrBody(pr) {
  const missing = [];
  const headings = headingsOf(pr.body);
  for (const section of PR_SECTIONS) {
    if (!headings.has(section)) missing.push(`PR #${pr.number} 缺少章節「${section}」`);
  }
  if (![...headings].some((h) => h.includes(PR_ACCEPTANCE_SECTION))) {
    missing.push(`PR #${pr.number} 缺少章節「${PR_ACCEPTANCE_SECTION}」`);
  }
  for (const field of ['Door', 'Blast Radius']) {
    if (!new RegExp(`\\*\\*${field}:\\*\\*`).test(pr.body ?? '')) missing.push(`PR #${pr.number} 缺少欄位「${field}」`);
  }
  return missing;
}

// 沒給來源時，被其他票當成父層的那張視為來源，不當成票檢查。
function ticketsOf(issues, source) {
  const parents = new Set(issues.map((i) => i.parent).filter((p) => p != null));
  return issues.filter((i) => source != null || !parents.has(i.number));
}

/** S2-05（#681）：規格與票的本文必須有「依據的決定」，列出票號、決策紀錄編號或「沒有」。只查有沒有，不查查不查得到。 */
function checkBasisLine(issue) {
  const line = basisLine(issue.body ?? '');
  if (line === null) return [`#${issue.number} 本文沒有「依據的決定：」那一行（列出票號與決策紀錄編號，沒有決策紀錄時寫「沒有」）`];
  const b = parseBasis(line);
  return b.none || b.issues.length > 0 || b.adrs.length > 0 ? [] : [`#${issue.number} 的「依據的決定」沒有列出任何票號、決策紀錄編號或「沒有」`];
}

function checkTicketIssues(issues, source) {
  const tickets = ticketsOf(issues, source);
  const missing = [];
  for (const t of tickets) {
    if (t.parent == null) missing.push(`#${t.number} 不是任何 issue 的子 issue`);
    else if (source != null && t.parent !== Number(source)) {
      missing.push(`#${t.number} 的父層是 #${t.parent}，不是來源 issue #${source}`);
    }
    if (tickets.length > 1 && t.blockedBy.length === 0 && t.blocking.length === 0) {
      missing.push(`#${t.number} 沒有原生阻擋關係（blocked-by 與 blocking 都是空的）`);
    }
  }
  return missing;
}

/** 這個工人沒呼叫過的巢狀 skill，轉成缺少項目的文字。 */
function checkRequired(required, loaded) {
  const have = new Set(loaded ?? []);
  return required
    .filter((name) => !(Array.isArray(name) ? name.some((n) => have.has(n)) : have.has(name)))
    .map((name) => {
      const names = Array.isArray(name) ? name : [name];
      const alt = names.length > 1 ? `，${names.slice(1).map((n) => `「${n}」`).join('、')}也可以` : '';
      return `沒有呼叫過 skill「${names[0]}」${alt}（用 Skill 工具載入，或讀它的 SKILL.md）`;
    });
}

const expandHome = (p) => (p === '~' || p.startsWith('~/') ? path.join(os.homedir(), p.slice(1)) : p);

/**
 * 從報告取出圖的來源檔（.html）與匯出檔（.svg、.png、.pdf）的路徑（#659）。
 * 只讀「來源檔：」與「匯出檔：」同一行之後的路徑。報告其他位置的檔名不算。
 * 欄位標籤可帶粗體或反引號。只寫檔名（沒有 / 或 ~）的路徑放進 bare，不算來源檔或匯出檔。
 */
export function extractDiagramPaths(report) {
  const sources = new Set();
  const exports = new Set();
  const bare = new Set();
  for (const m of String(report ?? '').matchAll(/(來源檔|匯出檔)[*`_\s]*[：:]([^\n]*)/g)) {
    for (const t of m[2].matchAll(/[A-Za-z0-9_.~/@-]+\.(html|svg|png|pdf)\b/g)) {
      const file = t[0];
      if (!file.includes('/')) {
        bare.add(file);
        continue;
      }
      const wantSource = m[1] === '來源檔';
      if (wantSource && t[1] === 'html') sources.add(file);
      else if (!wantSource && t[1] !== 'html') exports.add(file);
    }
  }
  return { sources: [...sources], exports: [...exports], bare: [...bare] };
}

/** 品牌設定檔 Semantic roles 表格 light 欄的色碼。 */
export function brandColors(profileText) {
  const colors = new Set();
  for (const line of String(profileText).split('\n')) {
    const m = line.match(/^\|\s*`[\w-]+`\s*\|[^|]*\|([^|]*)\|/);
    const hex = m?.[1].match(/#[0-9a-fA-F]{6}\b/);
    if (hex) colors.add(hex[0].toLowerCase());
  }
  return [...colors];
}

/**
 * diagram-design 的檢查。工具紀錄（toolRuns）每筆是 { kind, target, ok }，依時間由舊到新。
 * 每種檢查必須有一筆針對這張圖（target 沒記錄，或檔名與來源檔相同）的紀錄，而且最新一筆的 ok 不是 false。
 * 品牌檢查只在來源檔路徑含 docs/manual/ 時做，看來源檔是否含品牌設定檔至少 BRAND_MIN_COLORS 種顏色。設定檔或來源檔讀不到時不擋下。
 */
function checkDiagram({ report, toolRuns, root, fileExists, readFile }) {
  const missing = [];
  const { sources, exports: outs, bare } = extractDiagramPaths(report);
  const resolve = (f) => (path.isAbsolute(expandHome(f)) ? expandHome(f) : path.join(root, f));
  if (sources.length === 0) missing.push('報告沒有寫出圖的來源檔位置（.html，寫成「來源檔：路徑」）');
  if (outs.length === 0) missing.push('報告沒有寫出圖的匯出檔位置（.svg 或 .png，寫成「匯出檔：路徑」）');
  for (const f of bare) missing.push(`${f} 只有檔名。「來源檔：」與「匯出檔：」之後必須寫成相對於 repo 的路徑（例如 docs/manual/assets/diagrams/${f}）`);
  for (const f of [...sources, ...outs]) {
    if (!fileExists(resolve(f))) missing.push(`${f} 不存在（報告寫了這個位置）`);
  }
  const names = new Set(sources.map((s) => path.basename(s)));
  for (const { kind, label } of DIAGRAM_CHECKS) {
    const runs = toolRuns.filter((r) => r.kind === kind && (!r.target || names.size === 0 || names.has(path.basename(r.target)) || (Array.isArray(r.targets) && r.targets.some((t) => names.has(path.basename(t))))));
    if (runs.length === 0) missing.push(`沒有執行過${label}。照 diagram-design 的流程執行，不用手寫腳本取代`);
    else if (runs[runs.length - 1].ok === false) missing.push(`最後一次${label}回報有問題。修正後重新執行`);
  }
  for (const src of sources.filter((s) => s.includes('docs/manual/'))) {
    let colors;
    let html;
    try {
      colors = brandColors(readFile(path.join(root, BRAND_PROFILE_PATH)));
      html = String(readFile(resolve(src))).toLowerCase();
    } catch {
      continue; // 查不到套用與否，不擋下
    }
    if (colors.length < BRAND_MIN_COLORS) continue;
    const used = colors.filter((c) => html.includes(c)).length;
    if (used < BRAND_MIN_COLORS) missing.push(`${src} 沒有套用品牌設定檔 rent-cloud-admin（${BRAND_PROFILE_PATH}）的顏色，只找到 ${used} 種`);
  }
  return missing;
}

const RETRO_RE = new RegExp(RETRO_CATEGORIES.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|'), 'i');

async function mustFetch(fn, repo, n, what) {
  const got = await fn(repo, n);
  if (!got) throw new Error(`讀不到 ${what} #${n}`);
  return got;
}

/**
 * 檢查一份報告對應的產出物與必要的巢狀 skill。讀不到 GitHub 資料時丟出 Error。
 * @returns {Promise<{ ok: boolean, missing: string[] }>}
 */
export async function checkCompletion({ basisRequired = false, skill, report, source = null, repo = DEFAULT_REPO, fetchIssue, fetchPr, fetchPrState, fetchComments, loaded = [], toolRuns = [], loadTimes = {}, skills = [], root = process.cwd(), fileExists = fs.existsSync, readFile = (f) => fs.readFileSync(f, 'utf8') }) {
  const entry = CHECKLISTS[skill];
  if (!entry) return { ok: true, missing: [] };
  if (entry.kind === 'diagram') {
    // 沒有畫圖（#658）：報告寫「沒有畫圖：理由」就放行。
    // 報告同時寫了來源檔或匯出檔，代表畫過圖，宣告不算。
    // 工人執行過自我檢查或幾何檢查，也代表畫過圖。
    if (NO_DIAGRAM_RE.test(String(report ?? ''))) {
      const { sources, exports: exportFiles } = extractDiagramPaths(report);
      const drewDiagram = sources.length > 0 || exportFiles.length > 0 || toolRuns.some((r) => DIAGRAM_CHECKS.some((check) => check.kind === r.kind));
      if (!drewDiagram) return { ok: true, missing: [], notes: ['no-diagram'] };
    }
    const missing = [...checkRequired(entry.requires, loaded), ...checkDiagram({ report, toolRuns, root, fileExists, readFile })];
    return { ok: missing.length === 0, missing };
  }
  if (entry.kind === 'implement') {
    const r = await checkImplement({ skills: skills.length ? skills : [skill], report, source, repo, fetchPrState, runs: toolRuns, loadTimes });
    const missing = [...checkRequired(entry.requires, loaded), ...r.missing];
    return { ok: missing.length === 0, missing, notes: r.notes };
  }
  const numbers = extractIssueNumbers(report, source);
  const hasLine = String(report ?? '').split('\n').some((l) => OUTPUT_LINE_RE.test(l));
  const noNumber = [
    hasLine && source != null
      ? `「產出物：」行只有來源票 #${source}，沒有${entry.artifact}的編號。必須把建立的票號寫在「產出物：」行，例如「產出物：#659 到 #690」或「產出物：#659、#660」`
      : `報告沒有寫出${entry.artifact}的編號（寫成「產出物：#編號」）`,
  ];
  let missing = [];
  let issues = [];

  if (entry.kind === 'issues' || entry.kind === 'wayfinder') {
    if (numbers.length === 0) return { ok: false, missing: noNumber };
    for (const n of numbers) issues.push(await mustFetch(fetchIssue, repo, n, 'issue'));
    if (skill === 'to-spec') missing = [...issues.flatMap(checkSpecIssue), ...(basisRequired ? issues.flatMap(checkBasisLine) : [])];
    else if (skill === 'to-tickets') missing = [...checkTicketIssues(issues, source), ...(basisRequired ? ticketsOf(issues, source).flatMap(checkBasisLine) : [])];
    else missing = checkWayfinderIssues(issues);
  } else if (entry.kind === 'pr') {
    if (numbers.length === 0) return { ok: false, missing: noNumber };
    for (const n of numbers) missing.push(...checkPrBody(await mustFetch(fetchPr, repo, n, 'PR')));
  } else if (entry.kind === 'comment') {
    // 留言所在的票可以是來源票本身，所以來源不從編號清單排除。
    const targets = [...new Set([...numbers, ...(source != null ? [Number(source)] : [])])];
    if (targets.length === 0) return { ok: false, missing: noNumber };
    let found = false;
    let noNewError = false;
    for (const n of targets) {
      const comments = await mustFetch(fetchComments, repo, n, '留言所在的 issue');
      if (comments.some((c) => RETRO_RE.test(c))) found = true;
      if (comments.some((c) => RETRO_RE.test(c) && NO_NEW_ERROR.test(c))) noNewError = true;
    }
    if (!found) missing.push(`票 ${targets.map((n) => `#${n}`).join('、')} 沒有留言寫出改善類別（${RETRO_CATEGORIES.join('、')} 其中至少一項）`);
    // retro 的出錯紀錄（#686，S2-09）：出錯紀錄必須有一筆指到這張票的回顧留言。完成檢查拿到的留言只有內文，沒有編號，所以比對票號。
    // 回顧留言有一行「出錯紀錄：沒有新增」時，不要求出錯紀錄有一筆指到它。
    if (skill === 'retro' && !noNewError) {
      let entries = null;
      try {
        entries = parseErrorLog(readFile(path.join(root, ERROR_LOG))).rows.map(entryOf);
      } catch {
        missing.push(`出錯紀錄 ${ERROR_LOG} 讀不到`);
      }
      if (entries && !targets.some((n) => entries.some((e) => pointsTo(e, { issue: n })))) {
        missing.push(`出錯紀錄 ${ERROR_LOG} 沒有一筆的「來源的回顧留言」指到票 ${targets.map((n) => `#${n}`).join('、')} 的回顧留言（來源欄寫 \`#<票號> 留言 <留言編號>\`）`);
      }
    }
  }

  const required = typeof entry.requires === 'function' ? entry.requires(issues) : entry.requires;
  missing = [...checkRequired(required, loaded), ...missing];
  return { ok: missing.length === 0, missing };
}

// 完成檢查跑在 SubagentHandback 的 hook（逾時 30 秒），要讀整張票與全部留言，所以逾時給 15 秒。
const GH_TIMEOUT_MS = 15000;

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
number body state labels(first:50){nodes{name}} parent{number} blockedBy(first:50){nodes{number}} blocking(first:50){nodes{number}}}}}`;

/** 正式用的讀 issue 函式，透過 gh CLI。失敗或逾時時回傳 null。 */
export function fetchIssueWithGh(repo, number) {
  const [owner, name] = repo.split('/');
  const r = runGh(['api', 'graphql', '-H', 'GraphQL-Features: sub_issues', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${number}`], { timeoutMs: GH_TIMEOUT_MS });
  if (r.error || r.status !== 0) return null;
  try {
    const i = JSON.parse(r.stdout).data.repository.issue;
    if (!i) return null;
    return {
      number: i.number,
      body: i.body ?? '',
      state: i.state,
      labels: i.labels.nodes.map((l) => l.name),
      parent: i.parent?.number ?? null,
      blockedBy: i.blockedBy.nodes.map((x) => x.number),
      blocking: i.blocking.nodes.map((x) => x.number),
    };
  } catch {
    return null;
  }
}

/** 正式用的讀 PR 函式。失敗或逾時時回傳 null。 */
export function fetchPrWithGh(repo, number) {
  const r = runGh(['pr', 'view', String(number), '-R', repo, '--json', 'number,body'], { timeoutMs: GH_TIMEOUT_MS });
  if (r.error || r.status !== 0) return null;
  try {
    const p = JSON.parse(r.stdout);
    return { number: p.number, body: p.body ?? '' };
  } catch {
    return null;
  }
}

/**
 * 正式用的函式：查一個編號在 GitHub 上是 PR、issue、不存在（missing）還是查詢出錯（error，#454）。
 * 只有 GitHub 回 404 才算 missing。gh 不在 PATH、沒有網路、逾時、其他錯誤一律是 error。
 */
export function fetchPrStateWithGh(repo, number) {
  const r = runGh(['api', `repos/${repo}/issues/${number}`], { timeoutMs: GH_TIMEOUT_MS });
  if (r.error) return 'error';
  if (r.status !== 0) return /HTTP 404|Not Found/i.test(`${r.stderr ?? ''}${r.stdout ?? ''}`) ? 'missing' : 'error';
  try {
    return JSON.parse(r.stdout).pull_request ? 'pr' : 'issue';
  } catch {
    return 'error';
  }
}

/** 正式用的讀留言函式（issue 與 PR 通用）。失敗或逾時時回傳 null。 */
export function fetchCommentsWithGh(repo, number) {
  const r = runGh(['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/comments`], { timeoutMs: GH_TIMEOUT_MS });
  if (r.error || r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout).flat().map((c) => c.body ?? '');
  } catch {
    return null;
  }
}
