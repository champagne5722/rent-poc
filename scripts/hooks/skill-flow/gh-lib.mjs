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

/** 判斷函式查不到 GitHub 時丟這個錯。runCheck 放行並留 github-unavailable。 */
export class GithubUnavailable extends Error {
  constructor(message = '查不到 GitHub') {
    super(message);
    this.name = 'GithubUnavailable';
  }
}

/**
 * 執行 gh，回傳 spawnSync 的結果（status、stdout、stderr、error）。不丟錯。
 * 逾時有特別理由的呼叫端傳 timeoutMs，例如 Stop hook 的逾時是 30 秒，可以多等。
 */
export function runGh(args, { cwd, env, timeoutMs = DEFAULT_GH_TIMEOUT_MS, input } = {}) {
  return spawnSync('gh', args, { cwd, env, input, encoding: 'utf8', timeout: timeoutMs, killSignal: 'SIGKILL', maxBuffer: MAX_BUFFER });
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
