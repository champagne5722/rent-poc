// S2-03：Done 的功能必須在 demo 上（#679，規格 #658）。
// 條件一：每一項 Done 的功能，它的規格票對應的合併提交必須在 demo 分支裡。
// 條件二：demo 分支最近一次部署必須成功。
// 時間點：主控結束回合，而且這個回合寫過或更新過進度表（進度表上功能變成 Done 的時刻）。
// 程式只查「合併提交在 demo、部署成功」，畫面上看不看得到仍由使用者看。
// 查不到 GitHub 時丟 GithubUnavailable，由 runCheck 放行並留紀錄。GitHub 的查詢可注入，測試不連線。
import { spawnSync } from 'node:child_process';
import { GithubUnavailable } from './check-lib.mjs';
import { capMessage } from './lib.mjs';
import { currentPayload, ghFetchFacts, readFeatureList, REPO } from './progress-sheet.mjs';

export const CHECK_ID = 'S2-03';
export const DEMO_BRANCH = 'demo';
const GH_TIMEOUT_MS = 8000;
const WRITE_KINDS = ['progress-write', 'progress-update'];

const FIX_PUSH = '補法：1. 請主控把 `dev` 快轉推到 `demo`（`git push origin dev:demo`，說明在 docs/deployment.md）。2. 用 `gh run list --branch demo --limit 1` 等部署成功。3. 再結束回合。';

const gh = (args, cwd) => {
  const r = spawnSync('gh', args, { cwd, encoding: 'utf8', timeout: GH_TIMEOUT_MS, killSignal: 'SIGKILL' });
  if (r.error || r.status !== 0) throw new GithubUnavailable(`gh 失敗：${r.error?.code ?? r.status}`);
  return r.stdout;
};

/** 預設查詢：每張規格票被哪些已合併的 PR 關閉。回傳 { 票號: [合併提交的 SHA] }。 */
export async function ghFetchMergeCommits(numbers, { cwd } = {}) {
  if (numbers.length === 0) return {};
  const [owner, name] = REPO.split('/');
  const q = `query{repository(owner:"${owner}",name:"${name}"){${numbers.map((n) => `i${n}:issue(number:${n}){closedByPullRequestsReferences(first:20){nodes{merged mergeCommit{oid}}}}`).join(' ')}}}`;
  let repo;
  try {
    repo = JSON.parse(gh(['api', 'graphql', '-f', `query=${q}`], cwd)).data.repository;
  } catch (e) {
    throw e instanceof GithubUnavailable ? e : new GithubUnavailable('gh 輸出不是預期的 JSON');
  }
  const out = {};
  for (const n of numbers) {
    const nodes = repo?.[`i${n}`]?.closedByPullRequestsReferences?.nodes ?? [];
    out[n] = nodes.filter((p) => p?.merged && p.mergeCommit?.oid).map((p) => p.mergeCommit.oid);
  }
  return out;
}

/** 預設查詢：提交是不是在 demo 分支裡（compare 的狀態是 behind 或 identical）。回傳 { sha: boolean }。 */
export async function ghFetchInDemo(shas, { cwd } = {}) {
  const out = {};
  for (const sha of shas) {
    const status = gh(['api', `repos/${REPO}/compare/${DEMO_BRANCH}...${sha}`, '--jq', '.status'], cwd).trim();
    out[sha] = status === 'behind' || status === 'identical';
  }
  return out;
}

/** 預設查詢：demo 分支最近一次部署。回傳 { conclusion, status } 或 null（沒有執行紀錄）。 */
export async function ghFetchDeploy({ cwd } = {}) {
  try {
    const list = JSON.parse(gh(['run', 'list', '-R', REPO, '--branch', DEMO_BRANCH, '--limit', '1', '--json', 'conclusion,status'], cwd));
    return list[0] ?? null;
  } catch (e) {
    throw e instanceof GithubUnavailable ? e : new GithubUnavailable('gh 輸出不是預期的 JSON');
  }
}

export const defaultDemoDeps = () => ({ readList: readFeatureList, fetchFacts: ghFetchFacts, fetchMergeCommits: ghFetchMergeCommits, fetchInDemo: ghFetchInDemo, fetchDeploy: ghFetchDeploy });

const short = (sha) => String(sha).slice(0, 8);

/**
 * 判斷。features：[{ id, name, specs: [票號] }]，只含 Done 的功能。
 * 規格票沒有已合併的 PR 時，條件一無法判斷，不算違規。全部票都是這樣時放行，原因代號 no-merge-commit。
 * 回傳 { violation, reason, message? }。原因代號：not-in-demo、no-merge-commit（放行）、deploy-failed、deploy-running、deploy-unknown、demo-ok、no-done-feature。
 */
export function judgeDemo({ features, mergeCommits, inDemo, deploy, head = '' }) {
  const problems = [];
  let reason = null;
  let judged = 0;
  let undecidable = 0;
  for (const f of features) {
    for (const n of f.specs) {
      const shas = mergeCommits[n] ?? [];
      if (shas.length === 0) {
        // 條件一無法判斷（例如手動關票）：放行並留原因代號
        undecidable += 1;
        continue;
      }
      judged += 1;
      if (!shas.some((s) => inDemo[s])) {
        problems.push(`功能 ${f.id}「${f.name}」的規格票 #${n} 的合併提交 ${short(shas[0])} 不在 \`${DEMO_BRANCH}\` 分支裡。`);
        reason = 'not-in-demo';
      }
    }
  }
  if (judged > 0) {
    if (!deploy) {
      problems.push(`\`${DEMO_BRANCH}\` 分支沒有部署紀錄。`);
      reason ??= 'deploy-unknown';
    } else if (deploy.status !== 'completed') {
      problems.push(`\`${DEMO_BRANCH}\` 分支最近一次部署還在執行（${deploy.status}）。`);
      reason ??= 'deploy-running';
    } else if (deploy.conclusion !== 'success') {
      problems.push(`\`${DEMO_BRANCH}\` 分支最近一次部署沒有成功（${deploy.conclusion}）。`);
      reason ??= 'deploy-failed';
    }
  }
  if (problems.length === 0) return { violation: false, reason: features.length === 0 ? 'no-done-feature' : judged === 0 && undecidable > 0 ? 'no-merge-commit' : 'demo-ok' };
  return { violation: true, reason, message: capMessage([`${head}S2-03 Done 的功能必須在 demo 上被擋下：`, ...problems, FIX_PUSH]) };
}

/** 這個對話寫過或更新過進度表。 */
export const wroteProgress = (records) => records.some((r) => r?.type === 'activity' && WRITE_KINDS.includes(r.kind));

/** 算出現在 Done 的功能與它們的規格票（沒有 GitHub 票的規格略過）。 */
export async function doneFeatures({ readList, fetchFacts, cwd }) {
  const { rows } = await currentPayload({ readList, fetchFacts, cwd });
  const done = new Set(rows.features.filter((r) => r[4] === 'Done').map((r) => r[0]));
  return readList({ cwd }).features.filter((f) => done.has(f.id)).map((f) => ({ id: f.id, name: f.name, specs: f.specs.map((s) => s.issue).filter((n) => Number.isInteger(n)) }));
}

/** 判斷入口：查 GitHub 後交給 judgeDemo。 */
export async function evaluateDemo({ deps = {}, cwd, head = '' } = {}) {
  const d = { ...defaultDemoDeps(), ...deps };
  const features = (await doneFeatures({ readList: d.readList, fetchFacts: d.fetchFacts, cwd })).filter((f) => f.specs.length > 0);
  if (features.length === 0) return { violation: false, reason: 'no-done-feature' };
  const numbers = [...new Set(features.flatMap((f) => f.specs))];
  const mergeCommits = await d.fetchMergeCommits(numbers, { cwd });
  const inDemo = await d.fetchInDemo([...new Set(Object.values(mergeCommits).flat())], { cwd });
  const deploy = await d.fetchDeploy({ cwd });
  return judgeDemo({ features, mergeCommits, inDemo, deploy, head });
}

/** S2-03 的檢查：{ id, evaluate }。只在主控結束回合、而且這個回合寫過進度表時查。 */
export function createDemoCheck(deps = {}) {
  return {
    id: CHECK_ID,
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      if (!wroteProgress(ctx.records())) return { violation: false, reason: 'no-progress-write' };
      return evaluateDemo({ deps, cwd: event.cwd });
    },
  };
}

/** S1-06「產品 demo」列的條件，與 S2-03 同一個判斷。S2-03 是 block 時由這一列擋下，S2-03 自己只在 log-only 時記錄。 */
export async function demoRow(ctx) {
  if (ctx.phase !== 'stop' || ctx.map?.checks?.[CHECK_ID]?.status !== 'block') return null;
  if (!wroteProgress(ctx.records())) return null;
  const v = await evaluateDemo({ deps: ctx.demoDeps, cwd: ctx.cwd, head: '結束回合被擋下（S1-06，產品 demo）：' });
  return v.violation ? { reason: v.reason, message: v.message } : null;
}
