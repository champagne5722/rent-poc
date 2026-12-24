// 查 GitHub 與 git 的共用函式（規格 #658 整合分支的審查修正）。
// 檢查程式與指令都從這裡呼叫 gh 與 git，不各自包 spawnSync。
// 每次呼叫都有逾時，逾時時用 SIGKILL 結束行程，不留下卡住的 gh。
// 查不到 GitHub 時丟 GithubUnavailable。runCheck 放行並留 github-unavailable。
// 不依賴 Claude Code。
import { spawnSync } from 'node:child_process';

export const REPO = 'champagne5722/rent-poc';
/** 預設逾時。hook 的逾時是 10 秒，一次判斷最多呼叫一兩次 gh，所以預設 4 秒。 */
export const DEFAULT_GH_TIMEOUT_MS = 4000;
const MAX_BUFFER = 64 * 1024 * 1024;
const NOT_FOUND = /Could not resolve to an? (?:Issue|PullRequest)|not found|HTTP 404/i;

/** 整次執行查 GitHub 的時間總額（#1346）。結束回合 10 秒，關票、提交與發佈前 8 秒。 */
export const GITHUB_BUDGET_STOP_MS = 10000;
export const GITHUB_BUDGET_GATE_MS = 8000;

/**
 * 這個事件的時間總額（毫秒）。不套用時回傳 null：子代理的結束與回報（SubagentStop、SubagentHandback）、其他事件。
 * 理由：spawnSync 是同步的，check-lib 的計時器在查詢期間不會觸發，所以由這裡把剩餘時間當每次查詢的逾時。
 */
export function githubBudgetMs(event) {
  const name = event?.hook_event_name;
  if (name === 'Stop') return event.agent_id ? null : GITHUB_BUDGET_STOP_MS;
  if (name === 'PreToolUse') return event.tool_name === 'SubagentHandback' ? null : GITHUB_BUDGET_GATE_MS;
  return null;
}

let deadline = null;

/** 時間總額剩下的毫秒數；沒有總額時回傳 null。 */
export function githubRemainingMs() {
  return deadline === null ? null : Math.max(0, deadline - Date.now());
}

/**
 * 在時間總額內執行 fn（同步或 async）。已有總額在跑時，沿用它，不重算。
 * 總額用完後，runGh 立即丟 GithubUnavailable，不再開 gh。fn 結束時還原。
 */
export async function withGithubBudget(totalMs, fn) {
  if (deadline !== null || !Number.isFinite(totalMs)) return fn();
  deadline = Date.now() + totalMs;
  try {
    return await fn();
  } finally {
    deadline = null;
  }
}

/**
 * 批次查詢的逾時（#1346）：批次卡住時不得用完全部的時間總額，要替後面的檢查留時間。
 * 有總額時是 min(剩餘, max(4000, 剩餘 - 4000))：結束回合開始時 6 秒，發佈、關票、提交 4 秒。沒有總額時 30 秒。
 */
export function githubBatchTimeoutMs() {
  const left = githubRemainingMs();
  return left === null ? 30000 : Math.min(left, Math.max(4000, left - 4000));
}

/** 判斷函式查不到 GitHub 時丟這個錯。runCheck 放行並留 github-unavailable。 */
export class GithubUnavailable extends Error {
  constructor(message = '查不到 GitHub') {
    super(message);
    this.name = 'GithubUnavailable';
  }
}

/**
 * 執行 gh，回傳 spawnSync 的結果（status、stdout、stderr、error）。
 * 逾時有特別理由的呼叫端傳 timeoutMs，例如 Stop hook 的逾時是 30 秒，可以多等。
 * 有時間總額（withGithubBudget）時，每次的逾時不超過剩餘時間；剩餘時間用完時丟 GithubUnavailable，不開 gh。沒有總額時不丟錯。
 */
export function runGh(args, { cwd, env, timeoutMs = DEFAULT_GH_TIMEOUT_MS, input } = {}) {
  let timeout = timeoutMs;
  if (deadline !== null) {
    const left = deadline - Date.now();
    if (left <= 0) throw new GithubUnavailable('查 GitHub 的時間總額已用完');
    timeout = Math.min(timeoutMs, left);
  }
  return spawnSync('gh', args, { cwd, env, input, encoding: 'utf8', timeout, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER });
}

/** 執行 gh，回傳 stdout。出錯、逾時、結束碼不是 0 時丟 GithubUnavailable。 */
export function ghText(args, opts = {}) {
  const r = runGh(args, opts);
  if (r.error || r.status !== 0) throw new GithubUnavailable(`gh ${args[0]} 失敗：${r.error?.code ?? r.status} ${String(r.stderr ?? '').slice(0, 200)}`.trim());
  return r.stdout;
}

/** 執行 gh，回傳解析後的 JSON。輸出不是 JSON 時丟 GithubUnavailable。 */
export function ghJson(args, opts = {}) {
  const text = ghText(args, opts);
  try {
    return JSON.parse(text);
  } catch {
    throw new GithubUnavailable('gh 輸出不是 JSON');
  }
}

/** 票存在回傳 true，GitHub 回覆找不到回傳 false，其他情況丟 GithubUnavailable。 */
export function ghIssueExists(number, { repo = REPO, cwd, env = process.env, timeoutMs } = {}) {
  const r = runGh(['issue', 'view', String(number), '-R', repo, '--json', 'number'], { cwd, env, timeoutMs });
  if (!r.error && r.status === 0) return true;
  if (!r.error && NOT_FOUND.test(String(r.stderr ?? ''))) return false;
  throw new GithubUnavailable(`gh issue view 失敗：${r.error?.code ?? r.status}`);
}

/** 執行 git -C <目錄>，回傳 spawnSync 的結果。不丟錯。 */
export function git(cwd, args, { timeoutMs = DEFAULT_GH_TIMEOUT_MS } = {}) {
  return spawnSync('git', ['-C', cwd, ...args], { encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL' });
}
