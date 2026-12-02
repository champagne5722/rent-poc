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
// loaded 是這個工人載入過的 skill 名稱（Set 或陣列），由呼叫端從載入紀錄取得。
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
      issues.some((i) => i.state === 'CLOSED' && !i.labels.includes('wayfinder:map')) ? [] : ['grilling', 'domain-modeling'],
  },
  // implement SKILL.md：「Call the Skill tool with "tdd"」與完成後「call the Skill tool with "code-review"」。
  implement: { artifact: null, kind: 'none', requires: ['tdd', 'code-review'] },
  pr: { artifact: 'PR', kind: 'pr', requires: [] },
  // retro SKILL.md 步驟 1：「Call the Skill tool with writing-for-agents」。結論寫在票上的留言是 #298 的規定。
  retro: { artifact: '票上的留言', kind: 'comment', requires: ['writing-for-agents'] },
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
  for (const m of scope.matchAll(/(?:#|issues\/|pull\/)(\d+)\b/g)) found.add(Number(m[1]));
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

/** 這個工人沒呼叫過的巢狀 skill，轉成缺少項目的文字。 */
function checkRequired(required, loaded) {
  const have = new Set(loaded ?? []);
  return required
    .filter((name) => !have.has(name))
    .map((name) => `沒有呼叫過 skill「${name}」（用 Skill 工具載入，或讀它的 SKILL.md）`);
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
export async function checkCompletion({ skill, report, source = null, repo = DEFAULT_REPO, fetchIssue, fetchPr, fetchComments, loaded = [] }) {
  const entry = CHECKLISTS[skill];
  if (!entry) return { ok: true, missing: [] };
  const numbers = extractIssueNumbers(report, source);
  const noNumber = [`報告沒有寫出${entry.artifact}的編號（寫成「產出物：#編號」）`];
  let missing = [];
  let issues = [];

  if (entry.kind === 'issues' || entry.kind === 'wayfinder') {
    if (numbers.length === 0) return { ok: false, missing: noNumber };
    for (const n of numbers) issues.push(await mustFetch(fetchIssue, repo, n, 'issue'));
    if (skill === 'to-spec') missing = issues.flatMap(checkSpecIssue);
    else if (skill === 'to-tickets') missing = checkTicketIssues(issues, source);
    else missing = checkWayfinderIssues(issues);
  } else if (entry.kind === 'pr') {
    if (numbers.length === 0) return { ok: false, missing: noNumber };
    for (const n of numbers) missing.push(...checkPrBody(await mustFetch(fetchPr, repo, n, 'PR')));
  } else if (entry.kind === 'comment') {
    // 留言所在的票可以是來源票本身，所以來源不從編號清單排除。
    const targets = [...new Set([...numbers, ...(source != null ? [Number(source)] : [])])];
    if (targets.length === 0) return { ok: false, missing: noNumber };
    let found = false;
    for (const n of targets) {
      const comments = await mustFetch(fetchComments, repo, n, '留言所在的 issue');
      if (comments.some((c) => RETRO_RE.test(c))) found = true;
    }
    if (!found) missing.push(`票 ${targets.map((n) => `#${n}`).join('、')} 沒有留言寫出改善類別（${RETRO_CATEGORIES.join('、')} 其中至少一項）`);
  }

  const required = typeof entry.requires === 'function' ? entry.requires(issues) : entry.requires;
  missing = [...checkRequired(required, loaded), ...missing];
  return { ok: missing.length === 0, missing };
}

const QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issue(number:$n){
number body state labels(first:50){nodes{name}} parent{number} blockedBy(first:50){nodes{number}} blocking(first:50){nodes{number}}}}}`;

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
  const r = spawnSync('gh', ['pr', 'view', String(number), '-R', repo, '--json', 'number,body'], { encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return null;
  try {
    const p = JSON.parse(r.stdout);
    return { number: p.number, body: p.body ?? '' };
  } catch {
    return null;
  }
}

/** 正式用的讀留言函式（issue 與 PR 通用）。失敗或逾時時回傳 null。 */
export function fetchCommentsWithGh(repo, number) {
  const r = spawnSync('gh', ['api', '--paginate', '--slurp', `repos/${repo}/issues/${number}/comments`], { encoding: 'utf8', timeout: 15000 });
  if (r.error || r.status !== 0) return null;
  try {
    return JSON.parse(r.stdout).flat().map((c) => c.body ?? '');
  } catch {
    return null;
  }
}
