// ci-deploy 的前置判斷（issue 239）：決定要不要跑 `static`、`test`，以及這次是不是沿用已通過的結果。
//
// 輸出（寫入 $GITHUB_OUTPUT）：static、test、reuse（都是 'true' 或 'false'）與 reason（一行說明）。
// 保守原則：任何一步查詢失敗、資料不完整或判斷不了，一律輸出 static=true、test=true，照常跑全部。
//
// 四種情況：
// 1. draft 的 PR：略過 static 與 test。
// 2. 只改文件的 PR：略過 test，static 照跑。
// 3. 有程式碼改動的 ready PR：兩者都跑，與以前相同。
// 4. push dev、push demo 與手動重跑：找得到依據就略過兩者（見 findEvidence），找不到就照常跑。
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const WORKFLOW_FILE = 'ci-deploy.yml';

// Markdown 檔與 docs/ 下的檔視為文件，但測試會讀下列檔案的內容，改了它們必須跑測試：
// - 根目錄的 AGENTS.md、GLOSSARY.md、DESIGN.md（用詞檢查、設計 token 測試、pr-review 測試）
// - .github/ 下所有檔（pr-review-prompt.md 與 workflow 本身）
// - src、eslint-rules、scripts、db 下的 Markdown（raw-text-terms 檢查掃 src 的所有文字檔）
// - docs/agents/ 與 docs/research/asset-mgmt-platform/legal-sources/（條款測試讀公告原文）
const CODE_ROOTS = /^(src|eslint-rules|scripts|db|\.github|public|deploy)\//;
const READ_BY_TESTS = /^(AGENTS|GLOSSARY|DESIGN)\.md$|^docs\/agents\/|^docs\/research\/asset-mgmt-platform\/legal-sources\//;

export function isDocPath(path) {
  if (CODE_ROOTS.test(path) || READ_BY_TESTS.test(path)) return false;
  return path.startsWith('docs/') || /\.mdx?$/.test(path);
}

// 重新命名的檔要連舊路徑一起看：從 src 改名成 docs 下的 .md 仍然算程式碼改動。
export function isDocsOnly(paths) {
  return paths.length > 0 && paths.every(isDocPath);
}

export function decidePullRequest({ draft, paths }) {
  if (draft) {
    return { static: false, test: false, reuse: false, reason: 'draft PR：略過 static 與 test，轉成 ready 時會跑全部' };
  }
  if (isDocsOnly(paths)) {
    return { static: true, test: false, reuse: false, reason: `只改文件（${paths.length} 個檔）：略過 test，static 照跑` };
  }
  return { static: true, test: true, reuse: false, reason: 'ready 的 PR 有程式碼改動：跑全部' };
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
    const runs = await api(`repos/${repo}/actions/workflows/${WORKFLOW_FILE}/runs?head_sha=${candidate}&status=completed&per_page=100`);
    for (const run of runs.workflow_runs ?? []) {
      if (run.id === runId) continue;
      if (run.head_repository?.full_name !== repo) continue;
      const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
      const kind = judgeRunJobs(jobs ?? []);
      if (kind) return { candidate, runId: run.id, kind };
    }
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

const RUN_ALL = { static: true, test: true, reuse: false };

export async function plan({ env, api }) {
  const { EVENT_NAME: event, REPO: repo, SHA: sha, PR_NUMBER: number, PR_DRAFT: draft, RUN_ID: runId } = env;
  try {
    if (event === 'pull_request') {
      if (draft === 'true') return decidePullRequest({ draft: true, paths: [] });
      const paths = await listPullRequestPaths({ repo, number, api });
      return decidePullRequest({ draft: false, paths });
    }
    const evidence = await findEvidence({ repo, sha, runId: Number(runId), api });
    if (evidence) {
      const how = evidence.kind === 'tested' ? '真的跑過測試' : '本身也是沿用結果（鏈條最後是真的跑過測試的 run）';
      const from = evidence.candidate === sha ? '同一個 commit' : `tree 相同的 parent ${evidence.candidate}`;
      return { static: false, test: false, reuse: true, reason: `沿用 ${from} 的 run ${evidence.runId}：check 成功，${how}` };
    }
    return { ...RUN_ALL, reason: '找不到 tree 相同而且 check 成功的 commit：跑全部' };
  } catch (error) {
    return { ...RUN_ALL, reason: `判斷失敗，跑全部：${error.message}` };
  }
}

function ghApi(path) {
  return JSON.parse(execFileSync('gh', ['api', path], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await plan({ env: process.env, api: async (path) => ghApi(path) });
  const lines = [`static=${result.static}`, `test=${result.test}`, `reuse=${result.reuse}`, `reason=${result.reason}`];
  console.log(lines.join('\n'));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join('\n')}\n`);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `ci-deploy 前置判斷：${result.reason}\n`);
}
