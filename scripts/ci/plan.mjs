// ci-deploy 的前置判斷（issue 239、#713、#714、#1239）：決定這次要跑哪些工作，以及是不是沿用已通過的結果。
//
// 輸出（寫入 $GITHUB_OUTPUT）：
// - static、test、related、slop、image、reuse：'true' 或 'false'。test 是全部的 vitest（分片），related 是只跑和改動有關的 vitest。
// - usability：'all'（全站畫面）、'affected'（只量受影響的畫面，範圍由 affected.mjs 算）或 'none'。
// - reason：一行說明。類別只寫進步驟摘要。
// 保守原則：任何一步查詢失敗、資料不完整或判斷不了，一律跑全部。
//
// 檔分三類（見 classifyPath）：後台程式、工作習慣環境、文件。一個 PR 的類別取最高的一類。
// 後台程式裡再分出「只改畫面」（見 isUiPath 的正面清單）。
// 1. draft 的 PR：全部略過。
// 2. 只改文件的 PR：只跑 static。
// 3. 只改工作習慣環境、base 是 dev 的 PR：只跑 static。它們的測試是 test:scripts，由 skill-flow-tests 負責。
//    base 不是 dev 時 skill-flow-tests 不會執行，所以跑全部。
// 4. 只改畫面、base 是 dev 的 PR：related 取代 test，畫面只量受影響的，其餘照跑。
// 5. 其他有後台程式改動的 ready PR：test 全部跑，畫面只量受影響的，其餘照跑。
// 6. push dev、push demo 與手動重跑：image 一律跑。static 與 test 找得到依據就略過（見 findEvidence 與 findMergeEvidence）。
//    依據含 PR 的 run 實際測的合併 commit：tree 與這次相同才算（#1360，標題格式見 parseTestedMerge）。
// 7. push demo 與在 demo 手動重跑：另外要求全站畫面量過。相同內容沒有全站通過的紀錄就跑全站，失敗時 check 失敗，不部署。
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WORKFLOW_FILE = 'ci-deploy.yml';

export const CODE = 'code';
export const HARNESS = 'harness';
export const DOCS = 'docs';
// 類別的高低：後台程式 > 工作習慣環境 > 文件
const RANK = { [DOCS]: 0, [HARNESS]: 1, [CODE]: 2 };
export const CATEGORY_LABEL = { [CODE]: '後台程式', [HARNESS]: '工作習慣環境', [DOCS]: '文件' };

// 分類規則，由上往下，第一條符合的規則決定類別。正面清單：沒有任何規則符合的路徑一律當成後台程式，
// 所以新增目錄時忘了登記，結果是多跑測試，不會漏跑。
// 先列出「測試會讀」的例外，它們即使看起來像文件也是後台程式：
// - 條款原文（docs/research/asset-mgmt-platform/legal-sources/）：條款測試讀公告原文
// - 根目錄的 GLOSSARY.md、DESIGN.md：用詞檢查與設計文件的測試讀它們
// - src、eslint-rules、scripts、db、.github 等目錄下的 Markdown：raw-text-terms 檢查掃 src 的所有文字檔
export const RULES = [
  { name: 'legal-sources', category: CODE, test: /^docs\/research\/asset-mgmt-platform\/legal-sources\// },
  { name: 'root-tested-docs', category: CODE, test: /^(GLOSSARY|DESIGN)\.md$/ },
  // 工作習慣環境：主控、工人與 CI 檢查用的設定、檢查程式與流程說明
  { name: 'claude', category: HARNESS, test: /^\.claude\// },
  { name: 'hooks', category: HARNESS, test: /^scripts\/hooks\// },
  { name: 'pr-review-scripts', category: HARNESS, test: /^scripts\/ci\/(pr-review[^/]*|review-deps\/.*)$/ },
  { name: 'docs-agents', category: HARNESS, test: /^docs\/agents\// },
  // 暫留已刪除的 project.yaml、skill-flow-check.yml、pm-gate.yml 正則，確保本切換 PR 的刪除動作與舊單元測試仍正確歸類為 HARNESS。
  { name: 'root-harness', category: HARNESS, test: /^(AGENTS\.md|CLAUDE\.md|\.mcp\.json|skills-lock\.json|project\.yaml|project-gate\.json|\.diagram-design(\/.*)?)$/ },
  { name: 'changes-dir', category: HARNESS, test: /^changes\// },
  { name: 'harness-workflows', category: HARNESS, test: /^\.github\/(workflows\/(skill-flow-check|pr-review|pm-gate|gates)\.yml|pr-review-prompt\.md)$/ },
  // 後台程式的目錄與根目錄的設定檔。明確登記，讓「根目錄項目都有登記」的測試能分辨它們與預設。
  { name: 'code-roots', category: CODE, test: /^(src|eslint-rules|scripts|db|\.github|public|deploy|e2e)\// },
  { name: 'root-config', category: CODE, test: /^(\.dockerignore|\.env\.example|\.gitignore|Dockerfile|eslint\.config\.mjs|next\.config\.ts|package-lock\.json|package\.json|components\.json|playwright\.config\.ts|postcss\.config\.mjs|tsconfig\.json|vitest\.config\.ts|vitest\.setup\.ts)$/ },
  // 文件：docs/（docs/agents/ 與條款原文已在前面歸類）、純文件目錄與其餘 Markdown
  { name: 'docs-dir', category: DOCS, test: /^docs\// },
  { name: 'doc-roots', category: DOCS, test: /^(reports|assets|\.out-of-scope)\/|^\.gitbook\.yaml$/ },
  { name: 'markdown', category: DOCS, test: /\.mdx?$/ },
];

// 回傳 { category, rule }。rule 是符合的規則名稱，沒有規則符合時是 null（預設為後台程式）。
export function classifyPath(path) {
  const rule = RULES.find((r) => r.test.test(path));
  return rule ? { category: rule.category, rule: rule.name } : { category: CODE, rule: null };
}

// 重新命名的檔要連舊路徑一起看：從 src 改名成 docs 下的 .md 仍然算後台程式改動。
// 空清單視為後台程式：什麼都查不到時偏向安全。
export function classifyPaths(paths) {
  if (paths.length === 0) return CODE;
  let top = DOCS;
  for (const p of paths) {
    const { category } = classifyPath(p);
    if (RANK[category] > RANK[top]) top = category;
  }
  return top;
}

// 只改畫面（#1239）：正面清單。沒列在這裡的後台程式一律跑全部的測試。
// 列入的條件：只負責呈現，不含伺服器動作、資料庫存取、寫入請求，也不屬於合約、金額計算、資料與法規。plan.test.mjs 檢查清單內的檔符合條件。
// 刻意不列：合約、結算、委託、點交、修繕、權源、確認連結、承租人與前台（刊登有法規限制）的元件目錄、page.tsx（伺服器端讀資料與權限）。
const UI_COMPONENT_DIRS = ['asset-list', 'asset-overview', 'case-list', 'design-system-settings', 'desk', 'list-workspace', 'my-todo', 'page', 'property-list', 'reui', 'shell', 'workspace'];
// 上面目錄裡會送出請求、讀伺服器資料或決定法定期限怎麼寫的檔，照樣跑全部
export const UI_EXCEPT = new Set(['src/components/design-system-settings/DesignSystemSettings.tsx', 'src/components/shell/shell-data.ts', 'src/components/my-todo/DeadlineBasis.tsx', 'src/components/my-todo/MyTodoPeek.tsx']);
const UI_PATHS = [
  new RegExp(`^src/components/(${UI_COMPONENT_DIRS.join('|')})/`),
  // 樣式只影響呈現，所以不分目錄全部列入，含合約與前台的樣式檔
  /^src\/.*\.css$/,
  // 展示站的示範內容與目錄。brand、load、store 與 access 不列：它們讀寫資料庫或被 API 使用
  /^src\/lib\/design-system\/(catalog|demo-[a-z]+|showcase-view|view)(\.test)?\.ts$/,
  // 版面結構的守門測試與登記表
  /^src\/lib\/ui-structure\//,
  // 畫面測試本身與截圖基準
  /^e2e\//,
  /^DESIGN\.md$/,
  /^src\/lib\/legacy-antd-theme\.yaml$/,
];
export const isUiPath = (path) => !UI_EXCEPT.has(path) && UI_PATHS.some((re) => re.test(path));

// 後台程式的改動是不是都屬於畫面。文件與工作習慣環境的檔不影響判斷
export function isUiOnly(paths) {
  const code = paths.filter((p) => classifyPath(p).category === CODE);
  return code.length > 0 && code.every(isUiPath);
}

const JOBS = {
  none: { static: false, test: false, related: false, usability: 'none', slop: false, image: false, reuse: false },
  staticOnly: { static: true, test: false, related: false, usability: 'none', slop: false, image: false, reuse: false },
  ui: { static: true, test: false, related: true, usability: 'affected', slop: true, image: true, reuse: false },
  code: { static: true, test: true, related: false, usability: 'affected', slop: true, image: true, reuse: false },
  all: { static: true, test: true, related: false, usability: 'all', slop: true, image: true, reuse: false },
  reuse: { static: false, test: false, related: false, usability: 'none', slop: false, image: true, reuse: true },
};

const SKIP_REASON = {
  [DOCS]: (n) => `只改文件（${n} 個檔）：略過 test 與 image，static 照跑`,
  [HARNESS]: (n) => `只改工作習慣環境或文件（${n} 個檔），base 是 dev：略過 test 與 image，static 照跑。測試由 skill-flow-tests 負責`,
};

export function decidePullRequest({ draft, paths, base }) {
  if (draft) {
    return { ...JOBS.none, category: null, reason: 'draft PR：全部略過，轉成 ready 時會依類別判斷' };
  }
  const category = classifyPaths(paths);
  if (category === DOCS) return { ...JOBS.staticOnly, category, reason: SKIP_REASON[DOCS](paths.length) };
  if (category === HARNESS) {
    if (base === 'dev') return { ...JOBS.staticOnly, category, reason: SKIP_REASON[HARNESS](paths.length) };
    return { ...JOBS.all, category, reason: `只改工作習慣環境，但 base 是 ${base || '未知'}，不是 dev（skill-flow-tests 不會執行）：跑全部` };
  }
  if (base !== 'dev') return { ...JOBS.all, category, reason: `base 是 ${base || '未知'}，不是 dev：跑全部` };
  if (isUiOnly(paths)) return { ...JOBS.ui, category, ui: true, reason: `只改畫面（${paths.length} 個檔）：測試只跑和改動有關的與守門測試，畫面只量受影響的` };
  return { ...JOBS.code, category, reason: 'ready 的 PR 有後台程式改動：測試跑全部，畫面只量受影響的' };
}

// 依據：一次 ci-deploy 的 run，`check` 成功，而且下列兩者之一成立。
// (a) static 成功，而且至少一片 test 成功。`check` 成功代表所有片都成功，所以這是真的跑過測試。
// (b) `reuse` 工作成功。那次 run 自己也是依據另一次真的跑過測試的 run 才略過。鏈條因此回到 (a)。
// draft PR 與只改文件的 PR 的 `check` 也會成功，但它們沒有 (a) 也沒有 (b)，所以不算依據。
export function judgeRunJobs(jobs) {
  const by = (name) => jobs.filter((j) => j.name === name);
  const ok = (list) => list.length > 0 && list.every((j) => j.conclusion === 'success');
  if (!ok(by('check'))) return null;
  if (ok(by('reuse'))) return 'reuse';
  const tests = jobs.filter((j) => j.name.startsWith('test ('));
  if (ok(by('static')) && tests.some((j) => j.conclusion === 'success')) return 'tested';
  return null;
}

// 只改畫面的 run：check、static 與 test-related 都成功。它沒跑全部的測試，所以自己不算依據，
// 只有第一個 parent 另有依據時才能合起來用（見 findMergeEvidence）。
export function isUiRun(jobs) {
  const ok = (name) => jobs.some((j) => j.name === name && j.conclusion === 'success');
  return ok('check') && ok('static') && ok('test-related');
}

// 全站畫面量過：check 成功，而且 usability 工作裡「全站」那一步真的執行並成功。步驟名稱必須和 ci-deploy.yml 相同
export const FULL_USABILITY_STEP = '渲染檢查（全站）';
export function isFullUsabilityRun(jobs) {
  const step = jobs.find((j) => j.name === 'usability' && j.conclusion === 'success')?.steps?.find((s) => s.name === FULL_USABILITY_STEP);
  return step?.conclusion === 'success' && jobs.some((j) => j.name === 'check' && j.conclusion === 'success');
}

// 一個 commit 上有沒有符合 judge 的 run。judge 收到工作清單，回傳 null 或 false 代表不算。
// 不要求整個 run 已結束：check 成功時它的上游都已經成功，還在跑的只剩 image。只等 check，下一個合併才不會因為 image 還沒建完而重跑全部（#1239）。
async function findRun({ repo, sha, runId, api, judge }) {
  const runs = await api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${sha}&per_page=100`);
  for (const run of runs.workflow_runs ?? []) {
    if (run.id === runId) continue;
    if (run.head_repository?.full_name !== repo) continue;
    const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const kind = judge(jobs ?? []);
    if (kind) return { runId: run.id, kind };
  }
  return null;
}

// PR 的 run 測的是 GitHub 產生的合併 commit（pull_request 事件的 github.sha），runs API 的 head_sha 卻是 PR 的 head。
// ci-deploy.yml 的 run-name 在 pull_request 事件把合併 commit 寫在標題開頭：`[merge:<40 碼小寫十六進位>] <PR 標題>`（#1360）。
// 解析只認標題開頭的固定格式。PR 標題是別人寫的，只出現在前綴之後，不參與解析。格式不符一律回傳 null。
const TESTED_MERGE_TITLE = /^\[merge:([0-9a-f]{40})\] \S/;
export const parseTestedMerge = (title) => (typeof title === 'string' ? (title.match(TESTED_MERGE_TITLE)?.[1] ?? null) : null);

// PR 那次 run 實際測的合併 commit 和這次 commit 的 tree 相同，而且那次 run 符合 judge，才算依據。
// 下列任一項不成立就不算：run 來自本 repo、事件是 pull_request（push 的標題是 commit 訊息，別人寫得出相同格式）、
// 標題格式正確、合併 commit 讀得到、它的 parents 含這次的第二個 parent（PR head）、tree 相同。
// firstParent 有值時，合併 commit 的第一個 parent 也必須等於它（只改畫面的依據用，見 findEvidence）。
// 單一個 run 查詢失敗只跳過那一個。但列出 run 的查詢（第一個 api 呼叫）失敗會拋出例外，plan() 把整次判斷改成跑全部。全部找不到時，呼叫端也跑全部。
async function findTestedMergeRun({ repo, head, tree, firstParent, runId, api, judge }) {
  const runs = await api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${head}&per_page=100`);
  for (const run of runs.workflow_runs ?? []) {
    if (run.id === runId) continue;
    if (run.head_repository?.full_name !== repo) continue;
    if (run.event !== 'pull_request') continue;
    const mergeCommit = parseTestedMerge(run.display_title);
    if (!mergeCommit) continue;
    try {
      const commit = await api(`repos/${repo}/git/commits/${mergeCommit}`);
      if (commit.tree?.sha !== tree) continue;
      if (!(commit.parents ?? []).some((p) => p.sha === head)) continue;
      if (firstParent && commit.parents?.[0]?.sha !== firstParent) continue;
      const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      const kind = judge(jobs ?? []);
      if (kind) return { candidate: head, mergeCommit, runId: run.id, kind };
    } catch {
      continue;
    }
  }
  return null;
}

// 候選：commit 自己（同一個 commit 先推 dev 再推 demo）與它的每一個 parent
// （`--no-ff` 合併 commit 的第二個 parent 是 PR 的 head）。候選的 tree 必須與這個 commit 相同。
// PR 的 run 跑在 PR 與當時 dev 的合併結果上。PR head 已含最新的 dev 時，合併結果的 tree 等於 head 的 tree，上面的候選就找得到。
// head 落後時 tree 不同，所以最後多一個候選：第二個 parent 的 pull_request run 實際測的合併 commit，tree 相同才算（#1360）。
//
// sameFirstParent：只改畫面的 run（isUiRun）只跑 test-related，它的範圍來自 `git diff HEAD^1 HEAD`，
// 所以第一個 parent 不同時，跑過的測試不同。這時測過的合併 commit 的第一個 parent 也必須等於這次的第一個 parent。
// 完整測試（judgeRunJobs）測整份內容，推 demo 的全站畫面（isFullUsabilityRun）也量整份內容，所以兩者不加這個條件。
// 原本的候選（PR head 的 tree 等於這次的 tree）對只改畫面的 run 沒有這個條件，是既有的缺口，不在 #1360 範圍。
export async function findEvidence({ repo, sha, runId, api, judge = judgeRunJobs, sameFirstParent = false }) {
  const self = await api(`repos/${repo}/git/commits/${sha}`);
  const tree = self.tree.sha;
  const candidates = [sha];
  for (const parent of self.parents ?? []) candidates.push(parent.sha);
  for (const candidate of candidates) {
    if (candidate !== sha) {
      const commit = await api(`repos/${repo}/git/commits/${candidate}`);
      if (commit.tree.sha !== tree) continue;
    }
    const found = await findRun({ repo, sha: candidate, runId, api, judge });
    if (found) return { candidate, ...found };
  }
  const head = self.parents?.[1]?.sha;
  if (head) return findTestedMergeRun({ repo, head, tree, firstParent: sameFirstParent ? self.parents[0].sha : null, runId, api, judge });
  return null;
}

async function listPullRequestPaths({ repo, number, api }) {
  const paths = [];
  for (let page = 1; page <= 30; page += 1) {
    const files = await api(`repos/${repo}/pulls/${number}/files?per_page=100&page=${page}`);
    for (const file of files) {
      paths.push(file.filename);
      if (file.previous_filename) paths.push(file.previous_filename);
    }
    if (files.length < 100) return paths;
  }
  throw new Error('檔案數超過 3000，無法判斷');
}

const RUN_ALL = { ...JOBS.all, category: null };
// GitHub 的比較 API 最多列出 300 個檔。列滿代表清單可能被截斷。
const COMPARE_FILE_CAP = 300;

// 推 dev 的第二條沿用規則（#713、#1239）：這次合併相對第一個 parent 只改了工作習慣環境、文件或畫面，
// 而且第一個 parent 有依據，就沿用它的依據。檔案清單被截斷、查詢失敗或有畫面以外的後台程式改動時回傳 null，由呼叫端跑全部。
// 第一個 parent 的依據用 judgeRunJobs 判斷，所以沿用的鏈條最後回到真的跑過測試的 run。
export async function findMergeEvidence({ repo, sha, runId, api }) {
  const self = await api(`repos/${repo}/git/commits/${sha}`);
  const parent = self.parents?.[0]?.sha;
  if (!parent) return null;
  // 比較 API 只在第 1 頁列出改動的檔，per_page 與 page 只對 commits 分頁。所以只查第 1 頁，列滿 300 個檔就當成被截斷。
  const compare = await api(`repos/${repo}/compare/${parent}...${sha}`);
  const files = compare.files ?? [];
  if (files.length >= COMPARE_FILE_CAP) return null;
  const paths = [];
  for (const file of files) {
    paths.push(file.filename);
    if (file.previous_filename) paths.push(file.previous_filename);
  }
  const category = classifyPaths(paths);
  const ui = category === CODE && isUiOnly(paths);
  if (category === CODE && !ui) return null;
  const found = await findRun({ repo, sha: parent, runId, api, judge: judgeRunJobs });
  if (!found) return null;
  // 只改畫面：除了第一個 parent 的依據，還要有這份內容「只改畫面」的檢查結果。沒有時由這次 run 補跑
  const uiRun = ui ? await findEvidence({ repo, sha, runId, api, judge: isUiRun, sameFirstParent: true }) : null;
  return { parent, category, ui, uiRunId: uiRun?.runId ?? null, fileCount: paths.length, ...found };
}

const describeKind = (kind) => (kind === 'tested' ? '真的跑過測試' : '本身也是沿用結果（鏈條最後是真的跑過測試的 run）');

async function planPush({ event, repo, sha, ref, runId, api }) {
  // 推 dev、推 demo 與手動重跑：image 一律跑，只有 static 與測試可能沿用
  const evidence = await findEvidence({ repo, sha, runId, api });
  if (evidence) {
    const from = evidence.mergeCommit ? `PR 測過的合併 commit ${evidence.mergeCommit}（tree 相同，PR head ${evidence.candidate}）` : evidence.candidate === sha ? '同一個 commit' : `tree 相同的 parent ${evidence.candidate}`;
    return { ...JOBS.reuse, category: null, reason: `沿用 ${from} 的 run ${evidence.runId}：check 成功，${describeKind(evidence.kind)}。image 照跑` };
  }
  if (event === 'push' && ref === 'dev') {
    const merged = await findMergeEvidence({ repo, sha, runId, api });
    if (merged) {
      const base = `沿用第一個 parent ${merged.parent} 的 run ${merged.runId}，check 成功，${describeKind(merged.kind)}`;
      if (!merged.ui) return { ...JOBS.reuse, category: merged.category, reason: `這次合併只改${CATEGORY_LABEL[merged.category]}（${merged.fileCount} 個檔）：${base}。image 照跑` };
      if (merged.uiRunId) return { ...JOBS.reuse, category: merged.category, ui: true, reason: `這次合併只改畫面（${merged.fileCount} 個檔）：${base}，畫面的部分沿用 run ${merged.uiRunId}。image 照跑` };
      return { ...JOBS.ui, reuse: true, category: merged.category, ui: true, reason: `這次合併只改畫面（${merged.fileCount} 個檔）：${base}，畫面的部分沒有相同內容的結果，在這次補跑` };
    }
  }
  return { ...RUN_ALL, reason: '找不到可沿用的依據（tree 相同的 commit，或只改工作習慣環境、文件與畫面的合併）：跑全部' };
}

export async function plan({ env, api }) {
  const { EVENT_NAME: event, REPO: repo, SHA: sha, PR_NUMBER: number, PR_DRAFT: draft, PR_BASE: base, REF_NAME: ref, RUN_ID } = env;
  const runId = Number(RUN_ID);
  try {
    if (event === 'pull_request') {
      if (draft === 'true') return decidePullRequest({ draft: true, paths: [], base });
      const paths = await listPullRequestPaths({ repo, number, api });
      return decidePullRequest({ draft: false, paths, base });
    }
    const result = await planPush({ event, repo, sha, ref, runId, api });
    // 上示範站之前，全站畫面必須量過（#1239）。PR 只量受影響的畫面，所以在這裡補一輪完整的
    if (ref === 'demo' && result.usability !== 'all') {
      const full = await findEvidence({ repo, sha, runId, api, judge: (jobs) => (isFullUsabilityRun(jobs) ? 'full' : null) });
      if (full) return { ...result, reason: `${result.reason}。全站畫面沿用 run ${full.runId}` };
      return { ...result, usability: 'all', reason: `${result.reason}。部署前量全站畫面` };
    }
    return result;
  } catch (error) {
    return { ...RUN_ALL, reason: `判斷失敗，跑全部：${error.message}` };
  }
}

function ghApi(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

// 步驟摘要：類別、各工作的決定與理由
export function summarize(result) {
  const decide = (on) => (on ? '跑' : '略過');
  return [
    '### ci-deploy 前置判斷',
    '',
    `- 類別：${result.category ? CATEGORY_LABEL[result.category] : '不適用'}${result.ui ? '（只改畫面）' : ''}`,
    `- static：${decide(result.static)}`,
    `- test：${decide(result.test)}`,
    `- test-related：${decide(result.related)}`,
    `- usability：${{ all: '全站', affected: '受影響的畫面', none: '略過' }[result.usability]}`,
    `- slop：${decide(result.slop)}`,
    `- image：${decide(result.image)}`,
    `- 沿用已通過的結果：${result.reuse ? '是' : '否'}`,
    `- 理由：${result.reason}`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await plan({ env: process.env, api: async (path) => ghApi(path) });
  const lines = [...['static', 'test', 'related', 'usability', 'slop', 'image', 'reuse'].map((key) => `${key}=${result[key]}`), `reason=${result.reason.replace(/\s+/g, ' ')}`];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summarize(result)}\n`);
}
