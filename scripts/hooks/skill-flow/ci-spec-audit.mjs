// CI 的規格與決定查核檢查（#1110）。工作名稱 skill-flow-spec-audit。
// 輸入：環境變數 BASE_SHA、HEAD_SHA、PR_NUMBER。GitHub 用 gh（環境變數 GH_TOKEN）。
// 規則：從 PR 標題、本文與 commit 標題取出票號。每張票往上追（票本身、上層票），必須追到一張規格，
// 而且規格上有【決定查核】留言，留言時間晚於規格本文最後一次修改。PR 帶標籤 small-fix 時豁免。
// 先只記錄：一律結束碼 0。不合格用 ::warning:: 與 job summary 列出。檢查自身出錯也結束碼 0 並留 warning。
//
// 讀 GitHub 與 git 的函式是縫，測試換成假的：
//   fetchPr(n) -> { title, body, labels: string[] }
//   fetchTicket(n) -> null（查不到）或 { type: 'issue'|'pr', number, body, labels, createdAt, lastEditedAt, parent: number|null, comments: [{ body, createdAt }] }
//     parent 是 GitHub 的上層票（sub-issue 的 parent），沒有時是 null。
//   listCommitTitles(base, head) -> 非合併 commit 的標題陣列
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMapIssue, isSpecIssue } from './completion-checks.mjs';
import { AUDIT_MARK } from './decision-audit-checks.mjs';
import { REPO, ghJson, runGh } from './gh-lib.mjs';

export const EXEMPT_LABEL = 'small-fix';
export const MAX_HOPS = 5;

const refs = (text) => [...String(text ?? '').matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
const uniq = (a) => [...new Set(a)];

/** PR 本文：只取 Closes、Fixes、Resolves（含變化形）、「票」、「對應」後面的 #<數字>。 */
export function bodyTickets(body) {
  const re = /(?:\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)|票|對應)[\s:：]*(#\d+(?:\s*[,、，和及]\s*#\d+)*)/gi;
  return uniq([...String(body ?? '').matchAll(re)].flatMap((m) => refs(m[1])));
}

/** 取出票號。回傳 [{ number, from }]，同一個編號只留第一個來源。 */
export function extractTickets({ title, body, commitTitles }) {
  const found = new Map();
  const add = (n, from) => found.has(n) || found.set(n, from);
  for (const n of refs(title)) add(n, 'PR 標題');
  for (const n of bodyTickets(body)) add(n, 'PR 本文');
  for (const t of commitTitles) {
    const m = /^#(\d+)/.exec(String(t).trim());
    if (m) add(Number(m[1]), 'commit 標題');
  }
  return [...found].map(([number, from]) => ({ number, from }));
}

/** 本文「## Parent」段的第一個 #<數字>。 */
export function parentFromBody(body) {
  const m = /^##[ \t]*Parent[ \t]*\r?\n([\s\S]*?)(?=^##[ \t]|(?![\s\S]))/im.exec(String(body ?? ''));
  return m ? (refs(m[1])[0] ?? null) : null;
}

/** 規格的決定查核。回傳 null（合格）或不合格的原因。 */
export function auditProblem(spec) {
  const audits = (spec.comments ?? []).filter((c) => typeof c?.body === 'string' && c.body.trimStart().startsWith(AUDIT_MARK));
  if (audits.length === 0) return `規格 #${spec.number} 沒有${AUDIT_MARK}留言`;
  const edited = spec.lastEditedAt || spec.createdAt;
  const latest = audits.map((c) => c.createdAt).sort().at(-1);
  if (!(Date.parse(latest) > Date.parse(edited))) {
    return `規格 #${spec.number} 的${AUDIT_MARK}留言（${latest}）不晚於本文最後修改（${edited}），查核已過期`;
  }
  return null;
}

/** 追一張票。回傳 { ok, path: string[], reason, notes: string[] }。 */
export function traceTicket(number, fetchTicket) {
  const route = [];
  const notes = [];
  const seen = new Set();
  let cur = number;
  for (let hop = 0; hop <= MAX_HOPS; hop++) {
    if (seen.has(cur)) return { ok: false, path: route, reason: `追到重複的票 #${cur}，停止`, notes };
    seen.add(cur);
    let t;
    try {
      t = fetchTicket(cur);
    } catch (err) {
      return { ok: false, path: route, reason: `讀不到 #${cur}：${err?.message ?? err}`, notes };
    }
    if (!t) return { ok: false, path: route, reason: `查不到 #${cur}`, notes };
    const kind = isSpecIssue(t) ? '規格' : isMapIssue(t) ? '地圖' : '一般票';
    route.push(`#${cur}（${kind}）`);
    if (kind === '規格') {
      const problem = auditProblem(t);
      return problem ? { ok: false, path: route, reason: problem, notes } : { ok: true, path: route, notes, reason: `規格 #${cur} 有晚於本文修改的${AUDIT_MARK}留言` };
    }
    if (kind === '地圖') return { ok: false, path: route, reason: `追到地圖 #${cur}，沒有規格`, notes };
    if (t.parentError) notes.push(`查上層票失敗：${t.parentError}，改讀本文`);
    const parent = t.parent ?? parentFromBody(t.body);
    if (!parent) return { ok: false, path: route, reason: `#${cur} 沒有上層票，沒有追到規格`, notes };
    cur = parent;
  }
  return { ok: false, path: route, reason: `往上追超過 ${MAX_HOPS} 層，沒有追到規格`, notes };
}

/** 判斷整個 PR。回傳 { ok, exempt, results: [{ number, from, ...trace }], notes }。 */
export function judge({ pr, commitTitles, fetchTicket }) {
  if ((pr.labels ?? []).includes(EXEMPT_LABEL)) return { ok: true, exempt: true, results: [], notes: [] };
  const notes = [];
  const results = [];
  for (const { number, from } of extractTickets({ title: pr.title, body: pr.body, commitTitles })) {
    let t = null;
    try {
      t = fetchTicket(number);
    } catch {
      // 讀不到：交給 traceTicket 判定這一張票不合格
    }
    if (t?.type === 'pr') {
      notes.push(`#${number}（來源：${from}）是 PR，略過`);
      continue;
    }
    results.push({ number, from, ...traceTicket(number, fetchTicket) });
  }
  if (results.length === 0) return { ok: false, exempt: false, results, notes, reason: '取不到任何票號' };
  return { ok: results.every((r) => r.ok), exempt: false, results, notes };
}

export function formatReport(j) {
  const lines = [];
  if (j.exempt) return `規格與決定查核：豁免。PR 帶標籤 ${EXEMPT_LABEL}。`;
  lines.push(j.ok ? '規格與決定查核：合格。' : `規格與決定查核：不合格。${j.reason ? j.reason : ''}`.trim());
  for (const r of j.results) {
    lines.push(`- #${r.number}（來源：${r.from}）：${r.ok ? '合格' : '不合格'}。路徑：${r.path.join(' -> ') || '無'}。${r.reason}`);
    for (const n of r.notes ?? []) lines.push(`  - ${n}`);
  }
  for (const n of j.notes) lines.push(`- ${n}`);
  return lines.join('\n');
}

// ---- 正式的縫：gh 與 git ----

const TICKET_QUERY = `query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){issueOrPullRequest(number:$n){__typename ... on Issue{number body createdAt lastEditedAt labels(first:50){nodes{name}} comments(last:100){nodes{body createdAt}}}}}}`;

/** 解讀查上層票的 REST 結果。404 是沒有上層票；其他失敗帶錯誤訊息，呼叫端改讀本文。 */
export function parentFromRest(r) {
  if (!r.error && r.status === 0) {
    const out = String(r.stdout ?? '').trim();
    return /^\d+$/.test(out) ? { parent: Number(out), error: null } : { parent: null, error: null };
  }
  const err = String(r.stderr ?? '');
  if (!r.error && /HTTP 404|Not Found/i.test(err)) return { parent: null, error: null };
  return { parent: null, error: `${r.error?.code ?? `結束碼 ${r.status}`} ${err.trim().slice(0, 200)}`.trim() };
}

export function ghFetchPr(n, repo = REPO) {
  const r = ghJson(['pr', 'view', String(n), '-R', repo, '--json', 'title,body,labels'], { timeoutMs: 30000 });
  return { title: r.title ?? '', body: r.body ?? '', labels: (r.labels ?? []).map((l) => l.name) };
}

export function ghFetchTicket(n, repo = REPO) {
  const [owner, name] = repo.split('/');
  const r = ghJson(['api', 'graphql', '-f', `query=${TICKET_QUERY}`, '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${n}`], { timeoutMs: 30000 });
  const node = r?.data?.repository?.issueOrPullRequest;
  if (!node) return null;
  if (node.__typename !== 'Issue') return { type: 'pr', number: n };
  // 上層票：GitHub 的 sub-issue parent。沒有時 REST 回 404，改讀本文（呼叫端處理）。
  const { parent, error: parentError } = parentFromRest(runGh(['api', `repos/${repo}/issues/${n}/parent`, '--jq', '.number'], { timeoutMs: 30000 }));
  return {
    type: 'issue',
    number: node.number,
    body: node.body ?? '',
    labels: node.labels.nodes.map((l) => l.name),
    createdAt: node.createdAt,
    lastEditedAt: node.lastEditedAt,
    parent,
    parentError,
    comments: node.comments.nodes,
  };
}

export const gitCommitTitles = (base, head, cwd = process.cwd()) =>
  execFileSync('git', ['log', '--no-merges', '--format=%s', `${base}..${head}`], { cwd, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
    .split('\n')
    .filter(Boolean);

function summary(text) {
  if (process.env.GITHUB_STEP_SUMMARY) {
    try {
      fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `## skill-flow 規格與決定查核\n\n${text}\n`);
    } catch {
      // 摘要寫不進去不影響結果
    }
  }
}

/** 一律回傳 0。 */
export function main(env = process.env, seams = {}) {
  const log = seams.log ?? console.log;
  const fetchPr = seams.fetchPr ?? ghFetchPr;
  const fetchTicket = seams.fetchTicket ?? ghFetchTicket;
  const listCommitTitles = seams.listCommitTitles ?? gitCommitTitles;
  try {
    if (!env.BASE_SHA || !env.HEAD_SHA) throw new Error('缺少環境變數 BASE_SHA 或 HEAD_SHA');
    if (!env.PR_NUMBER) throw new Error('缺少環境變數 PR_NUMBER');
    const cache = new Map();
    const cached = (n) => {
      if (!cache.has(n)) cache.set(n, fetchTicket(n));
      return cache.get(n);
    };
    const j = judge({ pr: fetchPr(Number(env.PR_NUMBER)), commitTitles: listCommitTitles(env.BASE_SHA, env.HEAD_SHA), fetchTicket: cached });
    const text = formatReport(j);
    log(text);
    if (!j.ok) {
      if (j.results.length === 0) log(`::warning::規格與決定查核不合格：${j.reason}`);
      for (const r of j.results.filter((x) => !x.ok)) log(`::warning::#${r.number} 規格與決定查核不合格：${r.reason}`);
      log('這個工作先只記錄，不讓 PR 失敗。');
    }
    summary(text);
  } catch (err) {
    const text = `規格與決定查核：檢查自身出錯。${err?.message ?? err}`;
    log(text);
    log(`::warning::${text}`);
    summary(text);
  }
  return 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exit(main());
