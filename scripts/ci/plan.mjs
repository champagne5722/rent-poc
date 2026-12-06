// ci-deploy 的前置判斷（issue 239、713、714）：決定要不要跑 `static`、`test`、`image`，以及這次是不是沿用已通過的結果。
//
// 輸出（寫入 $GITHUB_OUTPUT）：static、test、image、reuse（都是 'true' 或 'false'）、category 與 reason（一行說明）。
// 保守原則：任何一步查詢失敗、資料不完整或判斷不了，一律輸出 static=true、test=true、image=true，照常跑全部。
//
// 檔分三類（見 classifyPath）：後台程式、工作習慣環境、文件。一個 PR 的類別取最高的一類。
// 1. draft 的 PR：略過 static、test 與 image。
// 2. 只改文件的 PR：略過 test 與 image，static 照跑。
// 3. 只改工作習慣環境、base 是 dev 的 PR：略過 test 與 image，static 照跑。它們的測試是 test:scripts，由 skill-flow-tests 負責。
//    base 不是 dev 時 skill-flow-tests 不會執行，所以跑全部。
// 4. 有後台程式改動的 ready PR：三者都跑，與以前相同。
// 5. push dev、push demo 與手動重跑：image 一律跑。static 與 test 找得到依據就略過（見 findEvidence 與 findMergeEvidence）。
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
// - 根目錄的 GLOSSARY.md、DESIGN.md：用詞檢查與設計 token 測試讀它們
// - src、eslint-rules、scripts、db、.github 等目錄下的 Markdown：raw-text-terms 檢查掃 src 的所有文字檔
export const RULES = [
  { name: 'legal-sources', category: CODE, test: /^docs\/research\/asset-mgmt-platform\/legal-sources\// },
  { name: 'root-tested-docs', category: CODE, test: /^(GLOSSARY|DESIGN)\.md$/ },
  // 工作習慣環境：主控、工人與 CI 檢查用的設定、檢查程式與流程說明
  { name: 'claude', category: HARNESS, test: /^\.claude\// },
  { name: 'hooks', category: HARNESS, test: /^scripts\/hooks\// },
  { name: 'pr-review-scripts', category: HARNESS, test: /^scripts\/ci\/(pr-review[^/]*|review-deps\/.*)$/ },
  { name: 'docs-agents', category: HARNESS, test: /^docs\/agents\// },
  { name: 'root-harness', category: HARNESS, test: /^(AGENTS\.md|CLAUDE\.md|\.mcp\.json|\.diagram-design(\/.*)?)$/ },
  { name: 'harness-workflows', category: HARNESS, test: /^\.github\/(workflows\/(skill-flow-check|pr-review)\.yml|pr-review-prompt\.md)$/ },
  // 後台程式的目錄與根目錄的設定檔。明確登記，讓「根目錄項目都有登記」的測試能分辨它們與預設。
  { name: 'code-roots', category: CODE, test: /^(src|eslint-rules|scripts|db|\.github|public|deploy|e2e)\// },
  { name: 'root-config', category: CODE, test: /^(\.dockerignore|\.env\.example|\.gitignore|Dockerfile|eslint\.config\.mjs|next\.config\.ts|package-lock\.json|package\.json|playwright\.config\.ts|tsconfig\.json|vitest\.config\.ts|vitest\.setup\.ts)$/ },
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
  return paths.reduce((top, p) => (RANK[classifyPath(p).category] > RANK[top] ? classifyPath(p).category : top), DOCS);
}

const SKIP_REASON = {
  [DOCS]: (n) => `只改文件（${n} 個檔）：略過 test 與 image，static 照跑`,
  [HARNESS]: (n) => `只改工作習慣環境或文件（${n} 個檔），base 是 dev：略過 test 與 image，static 照跑。測試由 skill-flow-tests 負責`,
};

export function decidePullRequest({ draft, paths, base }) {
  if (draft) {
    return { static: false, test: false, image: false, reuse: false, category: null, reason: 'draft PR：略過 static、test 與 image，轉成 ready 時會依類別判斷' };
  }
  const category = classifyPaths(paths);
  if (category === DOCS) {
    return { static: true, test: false, image: false, reuse: false, category, reason: SKIP_REASON[DOCS](paths.length) };
  }
  if (category === HARNESS) {
    if (base === 'dev') {
      return { static: true, test: false, image: false, reuse: false, category, reason: SKIP_REASON[HARNESS](paths.length) };
    }
    return { static: true, test: true, image: true, reuse: false, category, reason: `只改工作習慣環境，但 base 是 ${base || '未知'}，不是 dev（skill-flow-tests 不會執行）：跑全部` };
  }
  return { static: true, test: true, image: true, reuse: false, category, reason: 'ready 的 PR 有後台程式改動：跑全部' };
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

// 一個 commit 上有沒有依據的 run。findEvidence 與 findMergeEvidence 共用。
async function findRunEvidence({ repo, sha, runId, api }) {
  const runs = await api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${sha}&status=completed&per_page=100`);
  for (const run of runs.workflow_runs ?? []) {
    if (run.id === runId) continue;
    if (run.head_repository?.full_name !== repo) continue;
    const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
    const kind = judgeRunJobs(jobs ?? []);
    if (kind) return { runId: run.id, kind };
  }
  return null;
}

// 候選：commit 自己（同一個 commit 先推 dev 再推 demo）與它的每一個 parent
// （`--no-ff` 合併 commit 的第二個 parent 是 PR 的 head，tree 相同）。候選的 tree 必須與這個 commit 相同。
// PR 的 run 跑在 PR 與 base 的合併結果上。收票腳本要求 PR head 已含最新的 dev，這時合併結果的 tree 等於 head 的 tree。
export async function findEvidence({ repo, sha, runId, api }) {
  const self = await api(`repos/${repo}/git/commits/${sha}`);
  const tree = self.tree.sha;
  const candidates = [sha];
  for (const parent of self.parents ?? []) candidates.push(parent.sha);
  for (const candidate of candidates) {
    if (candidate !== sha) {
      const commit = await api(`repos/${repo}/git/commits/${candidate}`);
      if (commit.tree.sha !== tree) continue;
    }
    const found = await findRunEvidence({ repo, sha: candidate, runId, api });
    if (found) return { candidate, ...found };
  }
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

const RUN_ALL = { static: true, test: true, image: true, reuse: false, category: null };
// GitHub 的比較 API 最多列出 300 個檔。列滿代表清單可能被截斷。
const COMPARE_FILE_CAP = 300;

// 推 dev 的第二條沿用規則（issue 713）：這次合併相對第一個 parent 只改了工作習慣環境或文件，
// 而且第一個 parent 有依據，就沿用它的依據。檔案清單被截斷、查詢失敗或有後台程式改動時回傳 null，由呼叫端跑全部。
// 第一個 parent 的依據用 judgeRunJobs 判斷，所以沿用的鏈條最後回到真的跑過測試的 run。
export async function findMergeEvidence({ repo, sha, runId, api }) {
  const self = await api(`repos/${repo}/git/commits/${sha}`);
  const parent = self.parents?.[0]?.sha;
  if (!parent) return null;
  const paths = [];
  for (let page = 1; page <= COMPARE_FILE_CAP / 100; page += 1) {
    const compare = await api(`repos/${repo}/compare/${parent}...${sha}?per_page=100&page=${page}`);
    const files = compare.files ?? [];
    for (const file of files) {
      paths.push(file.filename);
      if (file.previous_filename) paths.push(file.previous_filename);
    }
    if (files.length < 100) break;
    if (page * 100 >= COMPARE_FILE_CAP) return null;
  }
  const category = classifyPaths(paths);
  if (category === CODE) return null;
  const found = await findRunEvidence({ repo, sha: parent, runId, api });
  return found ? { parent, category, fileCount: paths.length, ...found } : null;
}

export async function plan({ env, api }) {
  const { EVENT_NAME: event, REPO: repo, SHA: sha, PR_NUMBER: number, PR_DRAFT: draft, PR_BASE: base, REF_NAME: ref, RUN_ID: runId } = env;
  try {
    if (event === 'pull_request') {
      if (draft === 'true') return decidePullRequest({ draft: true, paths: [], base });
      const paths = await listPullRequestPaths({ repo, number, api });
      return decidePullRequest({ draft: false, paths, base });
    }
    // 推 dev、推 demo 與手動重跑：image 一律跑，只有 static 與 test 可能沿用
    const evidence = await findEvidence({ repo, sha, runId: Number(runId), api });
    if (evidence) {
      const how = evidence.kind === 'tested' ? '真的跑過測試' : '本身也是沿用結果（鏈條最後是真的跑過測試的 run）';
      const from = evidence.candidate === sha ? '同一個 commit' : `tree 相同的 parent ${evidence.candidate}`;
      return { static: false, test: false, image: true, reuse: true, category: null, reason: `沿用 ${from} 的 run ${evidence.runId}：check 成功，${how}。image 照跑` };
    }
    if (event === 'push' && ref === 'dev') {
      const merged = await findMergeEvidence({ repo, sha, runId: Number(runId), api });
      if (merged) {
        const how = merged.kind === 'tested' ? '真的跑過測試' : '本身也是沿用結果（鏈條最後是真的跑過測試的 run）';
        return {
          static: false, test: false, image: true, reuse: true, category: merged.category,
          reason: `這次合併只改${CATEGORY_LABEL[merged.category]}（${merged.fileCount} 個檔）：沿用第一個 parent ${merged.parent} 的 run ${merged.runId}，check 成功，${how}。image 照跑`,
        };
      }
    }
    return { ...RUN_ALL, reason: '找不到可沿用的依據（tree 相同的 commit，或只改工作習慣環境與文件的合併）：跑全部' };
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
    `- 類別：${result.category ? CATEGORY_LABEL[result.category] : '不適用'}`,
    `- static：${decide(result.static)}`,
    `- test：${decide(result.test)}`,
    `- image：${decide(result.image)}`,
    `- 沿用已通過的結果：${result.reuse ? '是' : '否'}`,
    `- 理由：${result.reason}`,
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await plan({ env: process.env, api: async (path) => ghApi(path) });
  const lines = [`static=${result.static}`, `test=${result.test}`, `image=${result.image}`, `reuse=${result.reuse}`, `reason=${result.reason}`];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summarize(result)}\n`);
}
