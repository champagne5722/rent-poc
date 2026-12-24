// 合併 PR 前的 CI 檢查（#453）。規格是 #298。
// 不依賴 Claude Code：parseMergeTarget 解析指令，summarizeChecks 判斷檢查結果，runMergeChecks 查 gh。
// 查不到（沒有網路、gh 出錯、逾時、輸出不是預期的 JSON）一律回傳 unknown，由呼叫端放行。
import { GithubUnavailable, runGh } from './gh-lib.mjs';
import { parseMergeStatement } from './merge-form.mjs';

/** 預設的 gh 逾時（毫秒）。必須小於 Claude Code 對 hook 設的 timeout（10 秒），逾時時才有機會留紀錄。 */
export const DEFAULT_TIMEOUT_MS = 6000;

/**
 * 從 `gh pr merge` 或 `gh api repos/<o>/<r>/pulls/<n>/merge` 取出目標。
 * 回傳 { selector, repo, auto }。selector 是編號、網址或分支，沒寫時是 null（gh 用目前分支的 PR）。
 * `gh pr merge` 用 shellWords 切字（merge-form.mjs），所以 `--subject="合併 1364 修正" 1365` 取到 1365（#1364）。
 */
export function parseMergeTarget(text) {
  const api = String(text).match(/\brepos\/([^\s/"']+\/[^\s/"']+)\/pulls\/(\d+|\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)\/merge\b/);
  // {owner}/{repo} 是 gh api 的佔位字，由 gh 依目前的目錄換成實際的 repo，這裡當成沒寫（#1364）
  if (api) return { selector: api[2], repo: /[{$]/.test(api[1]) ? null : api[1], auto: false };
  return parseMergeStatement(text) ?? { selector: null, repo: null, auto: false };
}

/**
 * 判斷 `gh pr checks --json name,bucket,state` 的結果。
 * 回傳 { status: 'complete'|'incomplete'|'unknown', failed, pending }。
 * bucket 是 pass 或 skipping 算通過。fail 與 cancel 算失敗，pending 算還在跑或排隊。沒有任何檢查時沒有東西在跑，算完成。
 */
export function summarizeChecks(checks) {
  if (!Array.isArray(checks)) return { status: 'unknown', error: 'not-array' };
  const failed = [];
  const pending = [];
  for (const k of checks) {
    const bucket = k?.bucket;
    if (typeof bucket !== 'string') return { status: 'unknown', error: 'no-bucket' };
    const name = String(k.name ?? '(未命名)');
    if (bucket === 'fail' || bucket === 'cancel') failed.push(name);
    else if (bucket === 'pending') pending.push(name);
    else if (bucket !== 'pass' && bucket !== 'skipping') return { status: 'unknown', error: `bucket:${bucket}` };
  }
  return { status: failed.length + pending.length === 0 ? 'complete' : 'incomplete', failed, pending };
}

/** 自動合併時，GitHub 必須等到這一項必要檢查。`check` 彙整型別檢查、ESLint 與所有測試分片。 */
export const AUTO_MERGE_REQUIRED = 'check';

/**
 * 執行 gh，回傳解析後的 JSON，或 { error }。
 * 走 gh-lib 的 runGh：閘門有整次執行的時間總額（withGithubBudget）時，每次的逾時不超過剩餘時間，用完時回傳 { error }（#1364）。
 */
function ghJson(op, args, env, timeoutMs) {
  let r;
  try {
    r = runGh(args, { cwd: op.cwd, env, timeoutMs });
  } catch (e) {
    if (e instanceof GithubUnavailable) return { error: 'budget-exhausted' };
    throw e;
  }
  if (r.error) return { error: r.error.code ?? 'spawn-error' };
  // gh 在有檢查失敗（結束碼 1）或還在跑（結束碼 8）時仍輸出 JSON，所以不看結束碼，只看輸出。
  try {
    return { parsed: JSON.parse(r.stdout) };
  } catch {
    return { error: `gh-exit-${r.status}` };
  }
}

const REQUIRED_QUERY =
  'query($owner:String!,$name:String!,$n:Int!){repository(owner:$owner,name:$name){pullRequest(number:$n){baseRef{branchProtectionRule{requiredStatusCheckContexts}}}}}';

/**
 * PR 目標分支的分支保護必要檢查。selector 必須是編號或 PR 網址，其他寫法回傳 null。
 * 不用 `gh pr checks --required`：它只列出已經開始跑的檢查，CI 剛開始時還沒有 `check`。
 */
function requiredContexts(op, selector, repo, env, timeoutMs) {
  const url = String(selector ?? '').match(/github\.com\/([^/\s]+)\/([^/\s]+)\/pull\/(\d+)/);
  const number = url ? url[3] : /^\d+$/.test(String(selector ?? '')) ? String(selector) : null;
  if (!number) return null;
  const [owner, name] = url ? [url[1], url[2]] : repo ? repo.split('/') : ['{owner}', '{repo}'];
  const args = ['api', 'graphql', '-F', `owner=${owner}`, '-F', `name=${name}`, '-F', `n=${number}`, '-f', `query=${REQUIRED_QUERY}`];
  const r = ghJson(op, args, env, timeoutMs);
  const list = r.parsed?.data?.repository?.pullRequest?.baseRef?.branchProtectionRule?.requiredStatusCheckContexts;
  return Array.isArray(list) ? list.map(String) : null;
}

/**
 * 查這個合併操作的 PR 檢查。env 可帶 SKILL_FLOW_MERGE_TIMEOUT_MS。
 * 自動合併（--auto）還沒跑完時，另查目標分支的必要檢查，放在 required。查不到時沒有 required，呼叫端照一般合併判斷。
 */
export function runMergeChecks(op, env = process.env) {
  try {
    // 閘門已經用 checkMergeForm 解析過指令（op.target）時直接用，不重切原始指令（#1364 第 5 輪）
    const { selector, repo, auto } = op.target ?? parseMergeTarget(op.text);
    const timeout = Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) > 0 ? Number(env.SKILL_FLOW_MERGE_TIMEOUT_MS) : DEFAULT_TIMEOUT_MS;
    const args = ['pr', 'checks'];
    if (selector) args.push(selector);
    args.push('--json', 'name,bucket,state');
    if (repo && !/^https?:\/\//.test(selector ?? '')) args.push('-R', repo); // 網址已經含 repo
    const all = ghJson(op, args, env, timeout);
    if (all.error) return { status: 'unknown', error: all.error };
    const summary = summarizeChecks(all.parsed);
    if (!auto || summary.status !== 'incomplete') return summary;
    // 兩次呼叫合計必須在 hook 的 10 秒內，第二次最多 3 秒。
    const required = requiredContexts(op, selector, repo, env, Math.min(timeout, 3000));
    return required ? { ...summary, required } : summary;
  } catch (e) {
    return { status: 'unknown', error: String(e?.message ?? e).slice(0, 80) };
  }
}
