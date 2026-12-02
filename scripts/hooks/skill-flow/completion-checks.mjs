// 完成檢查表（#307）：工人回報完成時，檢查它的產出物。
// 輸入：skill 名稱、工人的報告、來源 issue 編號、讀 issue 的函式。
// 輸出：{ ok, missing }。missing 是缺少項目的文字清單。
// 目前涵蓋 to-spec 與 to-tickets。要加別的 skill 時，在 CHECKLISTS 加一項，不改其他程式。
//
// 讀 issue 的函式是縫（seam）：測試換成假的，正式執行用 fetchIssueWithGh。
// fetchIssue(repo, number) 回傳 { number, body, labels: string[], parent: number|null, blockedBy: number[], blocking: number[] }。
// 讀不到（gh 失敗、逾時、issue 不存在）時回傳 null，checkCompletion 會丟出 Error。
// 呼叫端（completion-gate）接住這個 Error 並放行，因為讀不到不等於產出物有缺。
import { spawnSync } from 'node:child_process';

export const DEFAULT_REPO = 'champagne5722/rent-poc';

export const SPEC_SECTIONS = [
  'Problem Statement',
  'Solution',
  'User Stories',
  'Implementation Decisions',
  'Testing Decisions',
  'Out of Scope',
  'Further Notes',
];

export const CHECKLISTS = {
  'to-spec': { artifact: 'spec issue' },
  'to-tickets': { artifact: 'ticket issue' },
};

/** 這個 skill 有沒有完成檢查表。 */
export function hasChecklist(skill) {
  return Object.hasOwn(CHECKLISTS, skill);
}

/**
 * 從報告找出產出物的 issue 編號。
 * 報告有「產出物：」那一行時，只取那一行。沒有時取全文的 #N 與 issues/N。
 * 回傳去重後的編號，不含 source。
 */
export function extractIssueNumbers(report, source = null) {
  const text = String(report ?? '');
  const line = text.split('\n').find((l) => /^\s*[-*]?\s*產出物\s*[:：]/.test(l));
  const scope = line ?? text;
  const found = new Set();
  for (const m of scope.matchAll(/(?:#|issues\/)(\d+)\b/g)) found.add(Number(m[1]));
  if (source != null) found.delete(Number(source));
  return [...found];
}

function checkSpecIssue(issue) {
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

function checkTicketIssues(issues, source) {
  // 沒給來源時，被其他票當成父層的那張視為來源，不當成票檢查。
  const parents = new Set(issues.map((i) => i.parent).filter((p) => p != null));
  const tickets = issues.filter((i) => source != null || !parents.has(i.number));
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

/**
 * 檢查一份報告對應的產出物。讀不到 issue 時丟出 Error。
 * @returns {Promise<{ ok: boolean, missing: string[] }>}
 */
export async function checkCompletion({ skill, report, source = null, repo = DEFAULT_REPO, fetchIssue }) {
  const entry = CHECKLISTS[skill];
  if (!entry) return { ok: true, missing: [] };
  const numbers = extractIssueNumbers(report, source);
  if (numbers.length === 0) {
    return { ok: false, missing: [`報告沒有寫出${entry.artifact}的編號（寫成「產出物：#編號」）`] };
  }
  const issues = [];
  for (const n of numbers) {
    const issue = await fetchIssue(repo, n);
    if (!issue) throw new Error(`讀不到 issue #${n}`);
    issues.push(issue);
  }
  const missing = skill === 'to-spec' ? issues.flatMap(checkSpecIssue) : checkTicketIssues(issues, source);
  return { ok: missing.length === 0, missing };
}

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
number body labels(first:50){nodes{name}} parent{number} blockedBy(first:50){nodes{number}} blocking(first:50){nodes{number}}}}}`;

/** 正式用的讀 issue 函式，透過 gh CLI。失敗或逾時時回傳 null。 */
export function fetchIssueWithGh(repo, number) {
  const [owner, name] = repo.split('/');
  const r = spawnSync(
    'gh',
    ['api', 'graphql', '-H', 'GraphQL-Features: sub_issues', '-f', `query=${QUERY}`, '-f', `owner=${owner}`, '-f', `name=${name}`, '-F', `n=${number}`],
    { encoding: 'utf8', timeout: 15000 },
  );
  if (r.error || r.status !== 0) return null;
  try {
    const i = JSON.parse(r.stdout).data.repository.issue;
    if (!i) return null;
    return {
      number: i.number,
      body: i.body ?? '',
      labels: i.labels.nodes.map((l) => l.name),
      parent: i.parent?.number ?? null,
      blockedBy: i.blockedBy.nodes.map((x) => x.number),
      blocking: i.blocking.nodes.map((x) => x.number),
    };
  } catch {
    return null;
  }
}
