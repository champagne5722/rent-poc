// 讀來源。每個來源各自成功或失敗，互不影響：失敗時記下原因，頁面要寫出來。
// 只讀，不寫任何東西到 GitHub 或 Orca。輸出是一份快照；頁面只由快照決定，同一份快照畫出來的頁面相同。
import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { BOTS, OWNER_ACCOUNT, PROJECT, REGISTER_FALLBACK_REF, REGISTER_PATH, REPO } from './config.mjs';

const run = promisify(execFile);
const BIG = 256 * 1024 * 1024;
const GH = process.env.WORKBENCH_GH_BIN || 'gh';
const ORCA = process.env.WORKBENCH_ORCA_BIN || 'orca';

// 排程啟動時不知道人在哪個資料夾，所以固定讀這個程式所在的程式庫。
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '../..');
const git = async (...args) => (await run('git', args, { maxBuffer: BIG, cwd: ROOT, timeout: 60_000, killSignal: 'SIGKILL' })).stdout;
const wait = (ms) => new Promise((done) => { setTimeout(done, ms); });

// 只用這個帳號的登入。環境裡就算有別的帳號的憑證也不拿來用。金鑰只放在記憶體，不寫檔、不進快照。
let ghEnv;
const login = () => (ghEnv ??= (async () => {
  const env = { ...process.env };
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GH_HOST']) delete env[k];
  const { stdout } = await run(GH, ['auth', 'token', '-u', OWNER_ACCOUNT], { env, timeout: 15_000, killSignal: 'SIGKILL' });
  return { ...env, GH_TOKEN: stdout.trim() };
})());

const passing = (error) => error.killed || /HTTP 5\d\d|timed? ?out|connection reset|unexpected EOF|TLS handshake/i.test(`${error.stderr || ''} ${error.message}`);
/** 一時的網路問題再試兩次；登入失效、找不到、超過次數的不重試，重試也不會好。 */
async function gh(args) {
  const env = await login();
  for (let left = 2; ; left -= 1) {
    try { return (await run(GH, args, { maxBuffer: BIG, env, timeout: 25_000, killSignal: 'SIGKILL' })).stdout; } catch (error) {
      if (!left || !passing(error)) throw error;
      await wait(1500);
    }
  }
}
const ghJson = async (...args) => JSON.parse(await gh(['api', ...args]));

/** 讀到了但數量不對。訊息只有數字，可以直接顯示。 */
class Incomplete extends Error {}

/** 錯誤只留種類，不留指令、路徑或憑證。 */
export function describeError(error) {
  if (error instanceof Incomplete) return error.message;
  const text = `${error?.stderr || ''} ${error?.message || error}`;
  if (error?.killed) return '等太久沒有回應';
  if (error?.code === 'ENOENT') return '這台電腦找不到讀取它的程式';
  if (/401|Bad credentials|not logged|no oauth token/i.test(text)) return '沒有登入或登入已失效';
  if (/403|rate limit/i.test(text)) return '沒有權限，或超過每小時的讀取次數';
  if (/404|does not exist|exists on disk, but not in|invalid object name|unknown revision/i.test(text)) return '找不到這份資料';
  if (/ENOTFOUND|Could not resolve|connect|HTTP 5\d\d|network|timed? ?out|dial tcp/i.test(text)) return '連不上網路';
  if (/cannot lock ref|\.lock/i.test(text)) return '另一個工作正在更新程式庫';
  if (error instanceof SyntaxError) return '內容不是看得懂的格式';
  return '讀取失敗，原因不明';
}

export async function readIssues() {
  const [owner, name] = REPO.split('/');
  // 列表不回報總頁數，所以先問總數，抓完再核對；少了就當成讀取失敗，不拿不完整的資料畫頁面。
  const count = await ghJson('graphql', '-f', `query={repository(owner:"${owner}",name:"${name}"){issues{totalCount} pullRequests{totalCount}}}`);
  const total = count.data.repository.issues.totalCount + count.data.repository.pullRequests.totalCount;
  const page = (n) => `repos/${REPO}/issues?state=all&per_page=100&sort=created&direction=asc&page=${n}`;
  const raw = (await Promise.all(Array.from({ length: Math.ceil(total / 100) }, (_, i) => ghJson(page(i + 1))))).flat();
  if (raw.length < total) throw new Incomplete(`應有 ${total} 筆，只讀到 ${raw.length} 筆`);
  const issues = [];
  const pulls = [];
  for (const it of raw) {
    const base = {
      number: it.number, title: it.title, body: it.body || '', state: it.state,
      labels: it.labels.map((l) => l.name), createdAt: it.created_at, updatedAt: it.updated_at, closedAt: it.closed_at,
    };
    if (it.pull_request) pulls.push({ ...base, draft: Boolean(it.draft), mergedAt: it.pull_request.merged_at });
    else {
      issues.push({
        ...base, reason: it.state_reason,
        parent: it.parent_issue_url ? Number(it.parent_issue_url.split('/').pop()) : null,
        blockedCount: it.issue_dependencies_summary?.blocked_by ?? null, blockedBy: [],
        blockedTotal: it.issue_dependencies_summary?.total_blocked_by ?? 0, unblockedAt: null, assigned: it.assignees.length > 0,
      });
    }
  }
  const blocked = issues.filter((i) => i.state === 'open' && i.blockedTotal > 0);
  const chunks = [];
  for (let i = 0; i < blocked.length; i += 30) chunks.push(blocked.slice(i, i + 30));
  await Promise.all(chunks.map(async (chunk) => {
    const fields = chunk.map((i) => `i${i.number}:issue(number:${i.number}){blockedBy(first:50){nodes{number state closedAt}}}`).join(' ');
    const out = await ghJson('graphql', '-f', `query={repository(owner:"${owner}",name:"${name}"){${fields}}}`);
    for (const i of chunk) {
      const { nodes } = out.data.repository[`i${i.number}`].blockedBy;
      i.blockedBy = nodes.filter((n) => n.state === 'OPEN').map((n) => n.number).sort((a, b) => a - b);
      if (nodes.length && !i.blockedBy.length) i.unblockedAt = nodes.map((n) => n.closedAt).sort().at(-1);
    }
  }));
  return { issues, pulls };
}

/** 示範站的部署：只算 deploy 工作真的成功的那幾次。 */
export async function readDeploys(now) {
  const since = new Date(now.getTime() - 9 * 86400e3).toISOString().slice(0, 10);
  const query = (n) => `repos/${REPO}/actions/workflows/ci-deploy.yml/runs?branch=demo&per_page=100&created=%3E%3D${since}&page=${n}`;
  const first = await ghJson(query(1));
  const more = await Promise.all(Array.from({ length: Math.max(0, Math.ceil(first.total_count / 100) - 1) }, (_, i) => ghJson(query(i + 2))));
  const runs = [first, ...more].flatMap((p) => p.workflow_runs);
  if (runs.length < first.total_count) throw new Incomplete(`應有 ${first.total_count} 次，只讀到 ${runs.length} 次`);
  const done = runs.filter((r) => r.status === 'completed');
  // 一次問一百個部署的結果。逐一去問的話，連跑幾次就會被 GitHub 限流。
  const chunks = [];
  for (let i = 0; i < done.length; i += 100) chunks.push(done.slice(i, i + 100));
  const suites = await Promise.all(chunks.map((chunk) => {
    const ids = chunk.map((r) => `"${r.check_suite_node_id}"`).join(',');
    return ghJson('graphql', '-f', `query={nodes(ids:[${ids}]){... on CheckSuite{id checkRuns(first:5,filterBy:{checkName:"deploy"}){nodes{conclusion completedAt}}}}}`);
  }));
  const jobs = new Map(suites.flatMap((x) => x.data.nodes).filter(Boolean).map((n) => [n.id, n.checkRuns.nodes]));
  const out = done.map((r) => {
    if (!jobs.has(r.check_suite_node_id)) throw new Incomplete('有一次部署查不到結果');
    const deploy = jobs.get(r.check_suite_node_id).find((j) => j.conclusion === 'SUCCESS');
    return { id: r.id, sha: r.head_sha, conclusion: r.conclusion, deployed: Boolean(deploy), at: deploy?.completedAt || r.updated_at };
  });
  return out.sort((a, b) => a.at.localeCompare(b.at));
}

/** 示範站最近一次部署後驗收的每一項：程式真的在示範站上走過。 */
export async function readAcceptance(deploys) {
  const run = deploys.filter((d) => d.deployed).at(-1);
  if (!run) throw new Incomplete('最近沒有成功的部署');
  return acceptanceOf(run);
}

async function acceptanceOf(run) {
  const { jobs } = await ghJson(`repos/${REPO}/actions/runs/${run.id}/jobs?per_page=50`);
  const job = jobs.find((j) => j.name.startsWith('acceptance'));
  if (!job) throw new Incomplete('最近一次部署沒有驗收紀錄');
  const items = parseAcceptance(await gh(['api', `repos/${REPO}/actions/jobs/${job.id}/logs`]));
  if (!items.length) throw new Incomplete('驗收紀錄裡讀不到任何一項');
  // run 是那一次執行的編號：頁面用它連到那次走查的紀錄
  return { sha: run.sha, at: job.completed_at, items, run: run.id };
}

export const parseAcceptance = (log) => [...log.matchAll(/^\S+Z \| ([^|]+?) \| (通過|失敗|略過|未執行|這次沒驗) \|/gm)].map((m) => ({ name: m[1], result: m[2] }));

/** 功能清單與產品說明。併入 dev 之前先用這個程式所在的分支。needs 是屋主主線的需求清單（另一個檔，格式相同），有給就併進來。 */
export async function readPlan(needs) {
  const [path, product] = ['docs/agents/feature-list.json', 'PRODUCT.md'];
  const pick = async (ref) => ({ list: JSON.parse(await git('show', `${ref}:${path}`)), product: await git('show', `${ref}:${product}`) });
  const fresh = (p) => Array.isArray(p.list.features?.[0]?.capabilities);
  const dev = await pick('origin/dev');
  const plan = fresh(dev) ? { from: 'dev', ...dev } : { from: 'branch', ...(await pick('HEAD')) };
  if (!fresh(plan)) throw new Incomplete('功能清單還是舊的格式');
  return { ...plan, list: mergeNeeds(plan.list, needs ? JSON.parse(await readFile(needs, 'utf8')) : null) };
}

/** 需求清單照功能編號併進功能清單。同一個編號兩邊都有就停，不猜哪一份對。 */
export function mergeNeeds(list, needs) {
  if (!needs) return list;
  const extra = new Map(needs.features.map((f) => [f.id, f]));
  const features = list.features.map((f) => ({ ...f, capabilities: [...(extra.get(f.id)?.capabilities || []), ...f.capabilities] }));
  for (const f of needs.features) if (!features.some((x) => x.id === f.id)) throw new Incomplete(`需求清單的 ${f.id} 不在功能清單`);
  return { ...list, features };
}

/** 這個標題的測試在不在檔案裡、有沒有被跳過。只認測試的標題，寫在註解或別的字串裡不算。 */
export function findTest(body, title) {
  if (body === null) return 'missing';
  const quoted = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const line = body.replace(/\/\*[\s\S]*?\*\//g, '').split('\n').find((l) => !/^\s*\/\//.test(l) && new RegExp(`\\(\\s*(['"\`])${quoted}\\1\\s*,`).test(l));
  if (!line) return 'missing';
  return /\b(?:it|test|describe)(?:\.\w+)*\.(?:skip|todo)\b/.test(line) ? 'skipped' : 'found';
}

/** 這個標題的測試在檔案的第幾行；找不到是 null。頁面用它連到那個檢查的內容。 */
export function lineOf(body, title) {
  if (body === null) return null;
  const quoted = title.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const at = body.split('\n').findIndex((l) => !/^\s*\/\//.test(l) && new RegExp(`\\(\\s*(['"\`])${quoted}\\1\\s*,`).test(l));
  return at < 0 ? null : at + 1;
}

/**
 * 自動檢查：清單寫的那個檢查，示範站這一版的檔案裡還有，而且沒有被跳過。更新示範站之前全部要通過才會上去，所以有就是通過。
 * 這是間接的依據：沒有去讀測試報告逐項的結果（示範站那次沿用先前的結果，報告在更早的執行裡，還沒接）。
 */
export async function readEvidence(list, sha) {
  const checks = [...new Set(list.features.flatMap((f) => f.capabilities).flatMap((c) => [...(c.evidence || []), ...(c.examples || []).flatMap((e) => e.evidence || [])]).filter((e) => ['auto_test', 'data_check'].includes(e.type)).map((e) => e.check))];
  const files = new Map();
  await pool([...new Set(checks.map((c) => c.split(' › ')[0]))], 8, async (path) => { files.set(path, await git('show', `${sha}:${path}`).catch(() => null)); });
  const tests = Object.fromEntries(checks.sort().map((c) => { const [path, ...title] = c.split(' › '); return [c, findTest(files.get(path), title.join(' › '))]; }));
  // 最近三十天併進示範站這個版本的票。
  const log = await git('log', '--first-parent', '--since=30.days', '--format=%s', sha);
  const shipped = [...new Set([...log.matchAll(/^(?:合併\s*)?((?:#\d+[\s、,，]*)+)/gm)].flatMap((m) => [...m[1].matchAll(/\d+/g)].map((x) => Number(x[0]))))];
  const lines = Object.fromEntries(checks.sort().map((c) => { const [path, ...title] = c.split(' › '); return [c, lineOf(files.get(path), title.join(' › '))]; }).filter(([, n]) => n));
  return { sha, tests, shipped, lines };
}

export const parseWalk = (log) => [...log.matchAll(/^\S+Z \| [^|]+ \| \d+\. (\d+\. [^|]+?) \| (?:畫面|API) \| (通過|失敗|這次沒有執行) \|/gm)].map((m) => ({ name: m[1], result: m[2] }));
const WALK_RANK = { 通過: 0, 沒有執行: 1, 只做到一部分: 2, 失敗: 3 };
export function parseWalkExamples(log) {
  const byId = new Map();
  for (const part of log.split(/^\S+Z ### 例子對照\r?$/m).slice(1)) {
    const section = part.split(/^\S+Z ### /m)[0];
    for (const [, id, result, rawReason] of section.matchAll(/^\S+Z \| (F\d+-C\d+-E\d+) \| (通過|失敗|只做到一部分|沒有執行) \|([^|]*)\|/gm)) {
      const reason = rawReason.trim();
      const prev = byId.get(id);
      if (!prev || WALK_RANK[result] > WALK_RANK[prev.result] || (WALK_RANK[result] === WALK_RANK[prev.result] && !prev.reason && reason)) {
        byId.set(id, { id, result, reason });
      }
    }
  }
  return [...byId.values()];
}

/** 最近一次已結束、而且印得出例子對照表的示範站走查（不管成功失敗，最多往前看 10 次），以及那之後示範站改了哪些檔案。 */
export async function readWalk(live, { api = gh, diff = (a, b) => git('diff', '--name-only', a, b) } = {}) {
  const { workflow_runs: runs } = JSON.parse(await api(['api', `repos/${REPO}/actions/workflows/demo-walkthrough.yml/runs?branch=demo&status=completed&per_page=10`]));
  for (const run of runs.slice(0, 10)) {
    const { jobs } = JSON.parse(await api(['api', `repos/${REPO}/actions/runs/${run.id}/jobs?per_page=20`]));
    const job = jobs.find((j) => j.name === 'walk' && j.conclusion !== 'skipped') ?? jobs.find((j) => j.name !== 'refuse' && j.conclusion !== 'skipped');
    if (!job) continue;
    let log;
    try { log = await api(['api', `repos/${REPO}/actions/jobs/${job.id}/logs`]); } catch (e) {
      if (/404|410|not found|gone/i.test(`${e?.stderr || ''} ${e?.message || e}`)) continue;
      throw e;
    }
    const examples = parseWalkExamples(log);
    if (!examples.length) continue;
    const steps = parseWalk(log);
    const changed = live && live !== run.head_sha ? (await diff(run.head_sha, live)).trim().split('\n').filter(Boolean) : [];
    return { sha: run.head_sha, at: job.completed_at, steps, examples, changedSince: { [run.head_sha]: changed }, run: run.id };
  }
  throw new Incomplete(runs.length ? '最近 10 次走查都讀不到例子對照表' : '還沒有已結束的走查');
}

async function pool(items, size, fn) {
  const queue = [...items];
  await Promise.all(Array.from({ length: size }, async () => { while (queue.length) await fn(queue.shift()); }));
}

/** 還沒併入 dev 的分支，與它最後一次提交的時間。 */
export async function readBranches() {
  const [refs, pulls] = await Promise.all([
    git('for-each-ref', 'refs/remotes/origin', '--no-merged', 'origin/dev', '--format=%(refname:lstrip=3)%09%(committerdate:iso-strict)'),
    ghJson(`repos/${REPO}/pulls?state=all&sort=updated&direction=desc&per_page=100`),
  ]);
  const byHead = new Map();
  for (const p of pulls) if (!byHead.has(p.head.ref)) byHead.set(p.head.ref, { number: p.number, state: p.state });
  return refs.trim().split('\n').filter(Boolean).map((l) => l.split('\t')).filter(([n]) => n !== 'HEAD')
    .map(([name, at]) => ({ name, at: new Date(at).toISOString(), pull: byHead.get(name) || null })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readDesign() {
  const root = 'docs/design-atlas';
  const [readme, tree, dates] = await Promise.all([
    git('show', `origin/dev:${root}/README.md`),
    git('ls-tree', '-r', '--name-only', 'origin/dev', `${root}/diagrams`),
    git('log', '--format=%x01%aI', '--name-only', 'origin/dev', '--', `${root}/diagrams`),
  ]);
  const changed = {};
  for (const part of dates.split('\x01').filter(Boolean)) {
    const [at, ...files] = part.split('\n').filter(Boolean);
    for (const f of files) changed[f] ??= at;
  }
  const svgs = {};
  await Promise.all(tree.split('\n').filter((f) => f.endsWith('.svg')).map(async (f) => {
    svgs[f] = { svg: await git('show', `origin/dev:${f}`), changedAt: changed[f] || null };
  }));
  return { readme, svgs };
}

export async function readAdrs() {
  const files = (await git('ls-tree', '-r', '--name-only', 'origin/dev', 'docs/adr')).split('\n').filter((f) => /\/\d{4}-.*\.md$/.test(f));
  const changed = {};
  for (const part of (await git('log', '--format=%x01%aI', '--name-only', 'origin/dev', '--', 'docs/adr')).split('\x01').filter(Boolean)) {
    const [at, ...list] = part.split('\n').filter(Boolean);
    for (const f of list) changed[f] ??= at;
  }
  const out = await Promise.all(files.map(async (path) => ({ path, text: await git('show', `origin/dev:${path}`) })));
  return out.map(({ path, text }) => ({
    path, id: path.match(/\/(\d{4})-/)[1], changedAt: changed[path] || null,
    title: text.match(/^# (.+)$/m)?.[1]?.trim() || null,
    status: text.match(/^status:\s*(.+)$/m)?.[1]?.trim() || null,
  })).sort((a, b) => a.id.localeCompare(b.id));
}

export async function readRegister() {
  try {
    return { from: 'dev', register: JSON.parse(await git('show', `origin/dev:${REGISTER_PATH}`)) };
  } catch (error) {
    if (error instanceof SyntaxError) throw error;
    return { from: 'branch', register: JSON.parse(await git('show', `${REGISTER_FALLBACK_REF}:${REGISTER_PATH}`)) };
  }
}

/** 這張卡是哪個專案的：ours 這個專案、other 標題開頭寫了別的專案的代號、unmarked 沒寫。 */
export function cardProject(card, bot) {
  const repo = REPO.split('/')[1];
  const slug = card.title.match(/^([a-z][a-z0-9]*(?:-[a-z0-9]+)+)(?=[\s：:])/)?.[1];
  if (slug && slug !== repo) return 'other';
  return [bot, card.title, card.description, card.doneMeans].some((t) => t && (t.includes(PROJECT) || t.includes(repo))) ? 'ours' : 'unmarked';
}

/** 別的專案的卡一個字都不進快照；沒寫專案的只記編號與狀態，給漏接檢查。追蹤卡只取標題、狀態、問題與完成條件；工作階段連結、派工內容、工人的回報都不進快照。 */
export async function readCards() {
  const lists = await Promise.all(BOTS.map(async (bot) => {
    const items = [];
    let cursor = null;
    do {
      const args = ['bot', 'item', 'list', '--bot', bot, '--limit', '100', '--json', ...(cursor ? ['--cursor', cursor] : [])];
      const res = JSON.parse((await run(ORCA, args, { maxBuffer: BIG, timeout: 30_000, killSignal: 'SIGKILL' })).stdout);
      if (!res.ok) throw new Error(res.error?.message || 'orca');
      items.push(...res.result.items);
      cursor = res.result.nextCursor || res.result.cursor || null;
    } while (cursor);
    const of = (kind) => items.filter((i) => cardProject(i, bot) === kind);
    return {
      cards: of('ours').map((i) => ({ bot, number: i.number, title: i.title, status: i.status, question: i.question, doneMeans: i.doneMeans, updatedAt: i.updatedAt })),
      unmarked: of('unmarked').filter((i) => !['done', 'canceled', 'cancelled'].includes(i.status)).map((i) => ({ bot, number: i.number, status: i.status })),
    };
  }));
  const all = (k) => lists.flatMap((l) => l[k]).sort((a, b) => a.number - b.number);
  return { cards: all('cards'), unmarked: all('unmarked') };
}

/** 同一個程式庫常有別的工作同時在更新，被鎖住時等一下再試，最多四次。程式庫是公開的，抓的時候不帶任何帳號。 */
async function updateRepo() {
  for (let n = 1; ; n += 1) {
    try { await git('-c', 'credential.helper=', '-c', 'core.askPass=true', 'fetch', '--quiet', 'origin'); return true; } catch (error) {
      if (n === 4) throw error;
      await wait(n * 2000);
    }
  }
}

const taipeiDay = (iso) => new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Taipei' }).format(new Date(iso));

/** 前幾天每天最後一次更新示範站的實際結果。只有第一次算、還沒有歷史時才讀。哪一天讀不到就跳過那一天。 */
async function readPast(deploys, list, walkSha, now) {
  const last = new Map();
  for (const d of deploys) if (d.deployed && taipeiDay(d.at) < taipeiDay(now.toISOString())) last.set(taipeiDay(d.at), d);
  const out = await Promise.all([...last.values()].map(async (d) => {
    try {
      const [acceptance, evidence, changed] = await Promise.all([acceptanceOf(d), readEvidence(list, d.sha), walkSha ? git('diff', '--name-only', walkSha, d.sha) : '']);
      return { at: d.at, sha: d.sha, acceptance, evidence: { tests: evidence.tests }, changedSince: walkSha ? { [walkSha]: changed.trim().split('\n') } : {} };
    } catch { return null; }
  }));
  return out.filter(Boolean).sort((a, b) => a.at.localeCompare(b.at));
}

async function attempt(fn) {
  try {
    return { ok: true, at: new Date().toISOString(), data: await fn() };
  } catch (error) {
    return { ok: false, at: new Date().toISOString(), error: describeError(error) };
  }
}

export async function takeSnapshot(now = new Date(), { past: wantPast = false, needs = null } = {}) {
  // 抓最新的程式最慢，和不需要它的三個來源同時做；要讀程式庫內容的等它抓完。
  const fetching = attempt(updateRepo);
  const after = (fn) => fetching.then(() => attempt(fn));
  const [fetched, issues, cards, deploys, design, adrs, register, plan, branches] = await Promise.all([
    fetching, attempt(readIssues), attempt(readCards), attempt(() => readDeploys(now)), after(readDesign), after(readAdrs), after(readRegister), after(() => readPlan(needs)), after(readBranches),
  ]);
  // 依據要對示範站現在的版本查，不是對還沒上去的程式。
  const live = deploys.ok ? deploys.data.filter((d) => d.deployed).at(-1)?.sha : null;
  const [acceptance, walk, evidence] = await Promise.all([
    deploys.ok ? attempt(() => readAcceptance(deploys.data)) : deploys,
    attempt(() => readWalk(live)),
    plan.ok ? attempt(() => readEvidence(plan.data.list, live || 'origin/demo')) : plan,
  ]);
  const past = wantPast && deploys.ok && plan.ok ? await readPast(deploys.data, plan.data.list, walk.ok ? walk.data.sha : null, now) : [];
  return { version: 3, past, takenAt: now.toISOString(), sources: { fetched, issues, cards, deploys, acceptance, walk, design, adrs, register, plan, evidence, branches } };
}
