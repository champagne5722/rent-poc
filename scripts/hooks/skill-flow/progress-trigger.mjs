// 專案進度的觸發判斷（#720，規格 #658 的 S2-01）。
// 五種觸發（開票、關票、定案留言、合併 PR、工人回報完成）要看是不是「產品相關」才算數：
//   票：功能清單列出的規格票，或規格票的直接子票。
//   PR：改到的檔分類為後台程式（分類函式與 CI 共用，scripts/ci/plan.mjs 的 classifyPaths，#713、#714）。
// 取不到票號或 PR 號、查 PR 的檔失敗或被截斷時，算產品相關。連不上 GitHub 時丟 GithubUnavailable。
// 沒有任何觸發時不查 GitHub。不依賴 Claude Code。
import { CODE, classifyPaths } from '../../ci/plan.mjs';
import { GithubUnavailable, REPO, ghText, runGh } from './gh-lib.mjs';
import { readFeatureList } from './progress-sheet.mjs';

export const PROGRESS_TRIGGER_KINDS = ['issue-create', 'issue-close', 'decision-comment', 'pr-merge', 'worker-done'];
const LABEL = { 'issue-create': '開票', 'issue-close': '關票', 'decision-comment': '送出定案留言', 'pr-merge': '合併 PR', 'worker-done': '工人回報完成' };
/** GitHub 的 PR 檔案清單上限是 3000 個檔，到了上限就是被截斷。 */
const PR_FILES_LIMIT = 3000;
const GH_TIMEOUT_MS = 4000;

// ---------- 從指令與工具輸出取票號、PR 號 ----------

const textOf = (r) => (typeof r === 'string' ? r : [r?.stdout, r?.output, r?.content].filter((x) => typeof x === 'string').join('\n'));

/** 工具輸出裡的票網址的票號，依出現順序。gh issue create 會印出新票的網址。 */
export function issueNumbersInOutput(event) {
  return [...textOf(event?.tool_response).matchAll(/github\.com\/[^\s/]+\/[^\s/]+\/issues\/(\d+)/g)].map((m) => Number(m[1]));
}

// gh pr merge 的旗標中，下一個字是值的那些
const MERGE_VALUE_FLAGS = new Set(['-R', '--repo', '-b', '--body', '-F', '--body-file', '-t', '--subject', '-A', '--author-email', '--match-head-commit']);

/** 從合併的陳述取 PR 號（指令的數字、PR 網址，或 gh api 的 pulls 路徑）。取不到回傳 null。 */
export function parseMergeTarget(text) {
  const api = String(text).match(/\brepos\/[^\s/"']+\/[^\s/"']+\/pulls\/(\d+)/);
  if (api) return Number(api[1]);
  const tokens = String(text).split(/\s+/).map((t) => t.replace(/^["']|["']$/g, '')).filter(Boolean);
  const at = tokens.findIndex((t, i) => t === 'merge' && tokens[i - 1] === 'pr');
  for (let i = at + 1; at >= 0 && i < tokens.length; i += 1) {
    const t = tokens[i];
    if (MERGE_VALUE_FLAGS.has(t)) i += 1;
    else if (!t.startsWith('-')) {
      const n = /^\d+$/.test(t) ? t : /\/pull\/(\d+)/.exec(t)?.[1];
      return n ? Number(n) : null;
    }
  }
  return null;
}

// ---------- GitHub 查詢（預設實作，測試注入假的） ----------

/** 查票的上層票。回傳 { 票號: 上層票號或 null }。查不到丟 GithubUnavailable。 */
export async function ghFetchParents(numbers, { cwd, env = process.env } = {}) {
  if (numbers.length === 0) return {};
  const [owner, name] = REPO.split('/');
  const query = `query{repository(owner:"${owner}",name:"${name}"){${numbers.map((n) => `i${n}:issue(number:${n}){parent{number}}`).join(' ')}}}`;
  const stdout = ghText(['api', 'graphql', '-f', `query=${query}`], { cwd, env, timeoutMs: GH_TIMEOUT_MS });
  try {
    const repo = JSON.parse(stdout).data.repository;
    return Object.fromEntries(numbers.map((n) => [n, repo[`i${n}`].parent?.number ?? null]));
  } catch {
    throw new GithubUnavailable('gh 輸出不是預期的 JSON');
  }
}

/** 查 PR 改到的檔，改名的檔連舊路徑一起回傳。找不到 PR 或結果被截斷時回傳 null。其他失敗丟 GithubUnavailable。 */
export async function ghFetchPrFiles(pr, { cwd, env = process.env } = {}) {
  const r = runGh(['api', '--paginate', `repos/${REPO}/pulls/${pr}/files?per_page=100`, '--jq', '.[] | [.filename, (.previous_filename // "")] | @tsv'], { cwd, env, timeoutMs: GH_TIMEOUT_MS });
  if (!r.error && r.status !== 0 && /HTTP 404|Not Found/i.test(String(r.stderr ?? ''))) return null;
  if (r.error || r.status !== 0) throw new GithubUnavailable(`gh api 失敗：${r.error?.code ?? r.status}`);
  const rows = r.stdout.split('\n').filter(Boolean).map((l) => l.split('\t'));
  if (rows.length >= PR_FILES_LIMIT) return null;
  return rows.flatMap(([file, old]) => (old ? [file, old] : [file]));
}

// ---------- 判斷 ----------

/**
 * 找出這個對話第一個產品相關的觸發。回傳 { kind, label, ref } 或 null。
 * records：活動紀錄（依寫入順序）。deps：readList（功能清單）、fetchParents(numbers, opts)、fetchPrFiles(pr, opts)、cwd。
 * 觸發的數量放在 stats.triggers，讓呼叫端分辨「沒有觸發」與「觸發都不是產品相關」。
 */
export async function findProductTrigger(records, deps = {}, stats = {}) {
  const acts = records.filter((r) => r?.type === 'activity');
  const triggers = [];
  acts.forEach((r, index) => {
    if (PROGRESS_TRIGGER_KINDS.includes(r.kind)) triggers.push({ r, index });
  });
  stats.triggers = triggers.length;
  if (triggers.length === 0) return null;

  const { readList = readFeatureList, fetchParents = ghFetchParents, fetchPrFiles = ghFetchPrFiles } = deps;
  const list = readList({ cwd: deps.cwd });
  const specs = new Set(list.features.flatMap((f) => f.specs.map((s) => s.issue)).filter((n) => Number.isInteger(n)));
  const dispatchesBefore = (index) => acts.slice(0, index).filter((x) => x.kind === 'worker-dispatch');

  // 每個觸發的票號清單（null 代表取不到，當成產品相關）
  const issuesOf = ({ r, index }) => {
    if (r.kind === 'pr-merge') return [];
    if (r.kind === 'worker-done') {
      // 沒有票號的派工是查詢或審查，不算做票的工人，略過。完全沒有派工紀錄時判斷不出來，當成產品相關。
      const ds = dispatchesBefore(index);
      return ds.length === 0 ? null : ds.filter((d) => Number.isInteger(d.issue)).map((d) => d.issue);
    }
    return Number.isInteger(r.issue) ? [r.issue] : null;
  };
  const refs = triggers.map((t) => ({ ...t, issues: issuesOf(t) }));

  // 規格票以外的票一次查上層票。
  const toLookUp = [...new Set(refs.flatMap((t) => t.issues ?? []).filter((n) => !specs.has(n)))];
  const parents = toLookUp.length > 0 ? await fetchParents(toLookUp, { cwd: deps.cwd }) : {};
  const isProductIssue = (n) => specs.has(n) || (Number.isInteger(parents[n]) && specs.has(parents[n]));

  for (const t of refs) {
    const { r } = t;
    const label = LABEL[r.kind];
    if (r.kind === 'pr-merge') {
      if (!Number.isInteger(r.pr)) return { kind: r.kind, label, ref: '（沒有 PR 號）' };
      const files = await fetchPrFiles(r.pr, { cwd: deps.cwd });
      if (!Array.isArray(files) || files.length === 0 || classifyPaths(files) === CODE) return { kind: r.kind, label, ref: String(r.pr) };
      continue;
    }
    if (t.issues === null) return { kind: r.kind, label, ref: r.kind === 'worker-done' ? '（沒有派工紀錄）' : '（沒有票號）' };
    const hit = t.issues.find(isProductIssue);
    if (hit !== undefined) return { kind: r.kind, label, ref: `#${hit}` };
  }
  return null;
}

/** 觸發的文字，例如「關票 #11」「合併 PR 3」。 */
export const describeTrigger = (t) => `${t.label} ${t.ref}`;
