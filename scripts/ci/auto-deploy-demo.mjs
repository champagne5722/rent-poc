// 自動更新示範站（#1245）。由 .github/workflows/auto-deploy-demo.yml 的三個工作各呼叫一次，用法與開關見 docs/deployment.md 的「自動更新示範站」。
//
//   node scripts/ci/auto-deploy-demo.mjs promote   挑出要部署的版本，把 demo 快轉過去
//   node scripts/ci/auto-deploy-demo.mjs deploy    在 demo 啟動 ci-deploy，等部署與驗收跑完
//   node scripts/ci/auto-deploy-demo.mjs report    有問題時開票，同一種問題已有開著的票就留言
//
// 每個工作只輸出「問題的種類」（PROBLEMS 的鍵）。repo 與 Actions 的紀錄是公開的，
// 所以外部程式的錯誤原文不印出、不進輸出、不進票，票的文字全部是這個檔裡的固定句子。
import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { judgeRunJobs } from './plan.mjs';

const WORKFLOW = 'ci-deploy.yml';
const NOTHING = { sha: '', problem: '' };

const REDEPLOY = '修好後，合併到 `dev` 的下一版會自動部署。要重新部署同一版，執行 `gh workflow run ci-deploy.yml --ref demo`。';
// 問題的種類。一種問題同時最多一張開著的票
export const PROBLEMS = {
  diverged: { title: 'demo 有 dev 沒有的 commit，已停止更新', action: '沒有推送，也沒有強制推送。查出 `demo` 多出的 commit，把它們經 PR 併入 `dev`，之後就能快轉。' },
  'workflow-permission': { title: 'GitHub 拒絕內建 token 推送含 workflow 改動的版本', action: '`demo` 沒有更新。由有權限的人把上面的版本快轉推到 `demo`，推送後 `ci-deploy` 照常部署。做法見 `docs/deployment.md` 的「自動更新示範站」。' },
  push: { title: '推送 demo 失敗', action: '`demo` 沒有更新。看執行紀錄，並確認 `demo` 的分支規則沒有擋下 GitHub Actions。下一次合併會再試。' },
  promote: { title: '挑選版本的工作異常結束', action: '看執行紀錄。`demo` 是否已更新，以 `demo` 分支的版本為準。下一次合併會再試。' },
  dispatch: { title: 'demo 已更新，但沒有確認到部署啟動', action: '先看 `ci-deploy` 在 `demo` 有沒有執行。沒有時執行 `gh workflow run ci-deploy.yml --ref demo`。' },
  check: { title: '部署前的檢查沒有通過', action: `示範站維持舊版本。看執行紀錄裡失敗的工作。${REDEPLOY}` },
  deploy: { title: '部署沒有完成', action: `看執行紀錄的 \`deploy\` 工作。沒有自動回滾，也沒有動資料。${REDEPLOY}` },
  acceptance: { title: '部署後驗收沒有通過', action: `新版本已上線。看執行紀錄的步驟摘要，列有失敗的項目。沒有自動回滾，也沒有動資料；要不要回滾由人決定。${REDEPLOY}` },
  wait: { title: '等不到部署的結果', action: '等待的工作逾時、被取消或異常結束。看 `ci-deploy` 在 `demo` 的執行，確認部署與驗收的結果。' },
};

const succeeded = (jobs, name) => jobs.some((j) => j.name === name && j.conclusion === 'success');

// 推 dev 的那次執行是不是真的通過：執行的結論、check、image 都成功，而且有測試的依據（judgeRunJobs）。
// 執行的結論單獨不夠：工作被略過時結論仍是 success。
async function passed({ repo, run, api }) {
  if (run.event !== 'push' || run.head_branch !== 'dev' || run.status !== 'completed' || run.conclusion !== 'success') return false;
  const { jobs } = await api(`repos/${repo}/actions/runs/${run.id}/jobs?filter=latest&per_page=100`);
  return succeeded(jobs, 'image') && judgeRunJobs(jobs) !== null;
}

// GitHub API 的錯誤：訊息只有路徑與 HTTP 狀態碼，可以印進公開的紀錄。其他例外的訊息來源不明，只印類別
export class ApiError extends Error {}
export const safeReason = (error) => (error instanceof ApiError ? error.message : `程式例外 ${error?.name ?? ''}`);

function pushProblem(stderr) {
  if (/without `?workflows?`? (permission|scope)/.test(stderr)) return 'workflow-permission';
  if (/non-fast-forward|fetch first/.test(stderr)) return 'diverged';
  return 'push';
}

// 每次都重新挑「dev 上最新而且通過檢查的版本」，不看是哪一次合併觸發的。
// 所以排隊中的執行被較新的取代時，不會漏掉版本；最新的合併檢查失敗時，部署前一個通過的版本。
export async function promote({ env, api, push, log = console.error }) {
  if (env.AUTO_DEPLOY_DEMO !== 'true') return NOTHING;
  const repo = env.REPO;
  const compare = (base, head) => api(`repos/${repo}/compare/${base}...${head}`);
  if ((await compare('demo', 'dev')).behind_by > 0) return { sha: '', problem: 'diverged' };

  const { workflow_runs: runs } = await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?branch=dev&event=push&status=success&per_page=50`);
  for (const run of [...runs].sort((a, b) => b.run_number - a.run_number)) {
    const fromDemo = await compare('demo', run.head_sha);
    if (fromDemo.ahead_by === 0) return NOTHING; // 已是同一版，或比 demo 舊。再往下只會更舊
    if (fromDemo.behind_by > 0) continue; // 推過去不是快轉
    if ((await compare(run.head_sha, 'dev')).behind_by > 0) continue; // 已不在 dev 的歷史裡
    if (!(await passed({ repo, run, api }))) continue;
    try {
      push(run.head_sha);
    } catch (error) {
      let problem = pushProblem(String(error.stderr ?? ''));
      log(`推送 demo 被拒絕，分類：${problem}`);
      // 查完之後 demo 可能被別人更新了，所以重查一次再判斷是不是分岔
      if (problem === 'diverged' && (await compare('demo', 'dev')).behind_by === 0) {
        if ((await compare('demo', run.head_sha)).ahead_by === 0) {
          log('重查：demo 已是同一版或較新的 dev 版本，不用推送');
          return NOTHING;
        }
        problem = 'push';
      }
      // 版本寫進票裡，讓人知道是哪一版。這個工作會失敗，所以 deploy 工作不會執行
      return { sha: run.head_sha, problem };
    }
    return { sha: run.head_sha, problem: '' };
  }
  return NOTHING;
}

const MINUTE = 60_000;
// 自己的部署：部署前量全站畫面 30 分鐘、部署 20 分鐘、驗收 50 分鐘、啟動補資料 5 分鐘，共 105 分鐘。
// 排隊：部署要等前面一次補示範資料（工作上限 180 分鐘）加它接著跑的驗收（50 分鐘），共 230 分鐘（#1340）。
// 加起來 335 分鐘，取 340。GitHub 的工作上限是 360 分鐘；auto-deploy-demo.yml 的工作逾時必須比它長、比 360 短
export const MAX_WAIT_MINUTES = 340;
const MAX_WAIT = MAX_WAIT_MINUTES * MINUTE;
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function deployProblem(jobs) {
  if (!succeeded(jobs, 'check') || !succeeded(jobs, 'image')) return 'check';
  if (!succeeded(jobs, 'deploy')) return 'deploy';
  // 驗收是呼叫另一個 workflow，工作名稱是「acceptance / acceptance」
  const acceptance = jobs.filter((j) => /^acceptance( \/|$)/.test(j.name));
  return acceptance.length > 0 && acceptance.every((j) => j.conclusion === 'success') ? '' : 'acceptance';
}

// 內建 token 推送 demo 不會觸發 ci-deploy，所以明確啟動它。
// 等到整次執行結束才返回：workflow 的併發群組因此一次只放行一個版本，較舊的部署不會晚於較新的部署完成。
export async function deploy({ env, api, sleep = wait, now = Date.now, log = console.error }) {
  const { REPO: repo, SHA: sha } = env;
  const list = async () => (await api(`repos/${repo}/actions/workflows/${WORKFLOW}/runs?branch=demo&head_sha=${sha}&event=workflow_dispatch&per_page=100`)).workflow_runs;

  const failed = (error) => log(`查詢或啟動失敗：${safeReason(error)}`);

  let run;
  try {
    const before = new Set((await list()).map((r) => r.id));
    await api(`repos/${repo}/actions/workflows/${WORKFLOW}/dispatches`, { ref: 'demo' });
    // 啟動之後，執行要幾秒才會出現在列表
    for (let i = 0; i < 12 && !run; i += 1) {
      await sleep(10_000);
      run = (await list().catch((error) => (failed(error), []))).find((r) => !before.has(r.id));
    }
  } catch (error) {
    failed(error);
  }
  if (!run) return { runId: '', problem: 'dispatch' };

  const runId = String(run.id);
  const deadline = now() + MAX_WAIT;
  while (now() < deadline) {
    try {
      if ((await api(`repos/${repo}/actions/runs/${runId}`)).status === 'completed') {
        const { jobs } = await api(`repos/${repo}/actions/runs/${runId}/jobs?filter=latest&per_page=100`);
        return { runId, problem: deployProblem(jobs) };
      }
    } catch (error) {
      failed(error); // 下一輪再查，超過期限才算問題
    }
    await sleep(MINUTE);
  }
  return { runId, problem: 'wait' };
}

function findProblem(env) {
  const known = (kind, fallback) => (Object.hasOwn(PROBLEMS, kind) ? kind : fallback);
  // 工作逾時的結果是 cancelled，所以和 failure 一樣要開票
  if (['failure', 'cancelled'].includes(env.PROMOTE_RESULT)) return known(env.PROMOTE_PROBLEM, 'promote');
  if (['failure', 'cancelled'].includes(env.DEPLOY_RESULT)) return known(env.DEPLOY_PROBLEM, 'wait');
  return null;
}

// 只有這個 workflow 自己開的票才算（repo 是公開的，任何人都能在票裡貼上同樣的標記）
async function findOpenIssue({ repo, marker, api }) {
  for (let page = 1; ; page += 1) {
    const issues = await api(`repos/${repo}/issues?state=open&per_page=100&page=${page}`);
    const found = issues.find((i) => i.user?.login === 'github-actions[bot]' && i.body?.includes(marker));
    if (found || issues.length < 100) return found;
  }
}

export async function report({ env, api }) {
  const kind = findProblem(env);
  if (!kind) return;
  const repo = env.REPO;
  const link = (id) => `${env.SERVER_URL}/${repo}/actions/runs/${id}`;
  const marker = `<!-- auto-deploy-demo:${kind} -->`;
  const facts = [
    /^[0-9a-f]{40}$/.test(env.SHA) ? `- 版本：${env.SHA}` : null,
    /^\d+$/.test(env.DEPLOY_RUN_ID) ? `- 部署與驗收的執行紀錄：${link(env.DEPLOY_RUN_ID)}` : null,
    `- 自動更新的執行紀錄：${link(env.RUN_ID)}`,
  ].filter(Boolean).join('\n');

  const existing = await findOpenIssue({ repo, marker, api });
  if (existing) {
    await api(`repos/${repo}/issues/${existing.number}/comments`, { body: `同一個問題再次發生。\n\n${facts}` });
    return;
  }
  const { title, action } = PROBLEMS[kind];
  await api(`repos/${repo}/issues`, {
    title: `自動更新示範站：${title}`,
    body: `${facts}\n\n${action}\n\n同一個問題再發生時，會在這張票留言。處理完請關閉這張票。\n\n${marker}`,
    labels: ['needs-triage'],
  });
}

// body 有值時是 POST。失敗時只留 HTTP 狀態碼，不帶出回應原文
export function ghApi(path, body) {
  const args = body === undefined ? ['api', path] : ['api', '-X', 'POST', path, '--input', '-'];
  try {
    const out = execFileSync('gh', args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, input: body && JSON.stringify(body), stdio: ['pipe', 'pipe', 'pipe'] });
    return out.trim() ? JSON.parse(out) : null;
  } catch (error) {
    const status = String(error.stderr ?? '').match(/HTTP (\d{3})/)?.[1] ?? '未知';
    throw new ApiError(`GitHub API ${path.split('?')[0]} 失敗，HTTP ${status}`);
  }
}

// 一般推送，不加 --force，也不加 + 前綴：不是快轉時 git 自己會拒絕。推送前一刻 demo 被別人更新時也一樣。
// LC_ALL=C：pushProblem 比對的是英文訊息
const gitPush = (sha) => execFileSync('git', ['push', 'origin', `${sha}:refs/heads/demo`], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, LC_ALL: 'C' } });

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const api = async (path, body) => ghApi(path, body);
  const steps = { promote: () => promote({ env: process.env, api, push: gitPush }), deploy: () => deploy({ env: process.env, api }), report: () => report({ env: process.env, api }) };
  const step = process.argv[2];
  if (!Object.hasOwn(steps, step)) throw new Error('用法：auto-deploy-demo.mjs promote|deploy|report');
  const result = (await steps[step]()) ?? {};
  const lines = Object.entries(result).map(([key, value]) => `${key}=${value}`).join('\n');
  if (lines) console.log(lines);
  if (lines && process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines}\n`);
  if (step === 'promote' && !result.sha && !result.problem) console.log('沒有要部署的版本');
  if (result.problem) {
    console.error(`::error::自動更新示範站：${PROBLEMS[result.problem].title}`);
    process.exitCode = 1;
  }
}
