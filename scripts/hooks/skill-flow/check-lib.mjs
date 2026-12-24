// 檢查的共用基礎（#662，規格 #658「每道檢查共用的規則」）。
// 每道新檢查只寫「判斷函式」，狀態、出錯放行、逾時、判斷紀錄與統計都由 runCheck 處理。
// 不依賴 Claude Code：輸入事件、對照表與判斷函式，輸出決策並寫一筆判斷紀錄。
import { readLoads, readSessionRecords } from './artifact-gate-lib.mjs';
import { GithubUnavailable, githubBudgetMs, withGithubBudget } from './gh-lib.mjs';
import { appendRecord, baseRecord, capMessage, decisionLogPath, defaultLogDir, isEnforced, logError } from './lib.mjs';

/** 檢查的兩種狀態。對照表 `checks.<編號>.status` 沒寫時是 log-only。 */
export const STATUS = { LOG_ONLY: 'log-only', BLOCK: 'block' };
export const DEFAULT_TIMEOUT_MS = 5000;
const ID_RE = /^[A-Za-z0-9][A-Za-z0-9-]*$/;
const REASON_RE = /^[a-z0-9][a-z0-9-]*$/;

// GithubUnavailable 定義在 gh-lib.mjs。這裡再匯出，舊的匯入路徑照用。
export { GithubUnavailable };

/** 紀錄裡的 type 欄位。統計指令依 type 分組，所以每道檢查在統計裡各有一列。 */
export const checkType = (id) => `check:${id}`;

/** 某道檢查的狀態。對照表沒登記、狀態不是 block 時一律是 log-only。 */
export function checkStatus(map, id) {
  return map?.checks?.[id]?.status === STATUS.BLOCK ? STATUS.BLOCK : STATUS.LOG_ONLY;
}

/**
 * 跑一道檢查。
 * check.id：檢查的編號（例如 R-01）。
 * check.evaluate(event, ctx)：回傳 { violation: boolean, reason, message? }，可以是 async。
 *   reason 是原因代號（小寫英數與 -）。違規時 message 寫出缺哪一項與怎麼補。
 *   ctx：{ hasLoaded(skill), loadUnreadable(), records(), logDir, env, map }。
 *   records() 回傳發出者自己的載入與活動紀錄，依寫入的先後排列（#665）。
 *   hasLoaded 只看發出者自己的載入紀錄。子代理借不到主控的紀錄。
 * 回傳 { action, reason, status, message? }。
 *   allow：沒有違規。
 *   block：違規，狀態是 block，而且總開關 enforce 是 true。
 *   warn：違規，但狀態是 log-only 或 enforce 不是 true。只記錄。
 *   note：檢查自己出錯、逾時、查不到 GitHub。一律放行。
 * 每次呼叫留一筆判斷紀錄，欄位：type（check:<編號>）、check、status、reason、action，加 baseRecord 的欄位。
 * check.recordTool 是 true 時，紀錄另有 tool_name 欄位（工具名稱）。
 * 紀錄不含提示、回覆與留言內容。寫不進紀錄時照樣回傳決策，不丟錯。
 */
export async function runCheck(check, event, map, { env = process.env, timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  const id = check?.id;
  const status = checkStatus(map, id);
  const startedAt = Date.now();
  let result;
  try {
    if (typeof id !== 'string' || !ID_RE.test(id)) throw new Error('檢查的編號格式錯誤');
    const logDir = defaultLogDir(env);
    const loads = readLoads(logDir, event);
    const ctx = {
      hasLoaded: (skill) => loads.records.some((r) => r.skill === skill),
      loadUnreadable: () => loads.unreadable,
      records: () => readSessionRecords(logDir, event).records,
      logDir,
      env,
      map,
    };
    // 查 GitHub 有整次執行的時間總額（#1346）：spawnSync 是同步的，下面的計時器擋不住它
    const verdict = await withGithubBudget(githubBudgetMs(event), () => withTimeout(Promise.resolve().then(() => check.evaluate(event, ctx)), timeoutMs));
    const reason = typeof verdict?.reason === 'string' && REASON_RE.test(verdict.reason) ? verdict.reason : 'no-reason';
    if (!verdict?.violation) result = { action: 'allow', reason, status };
    else {
      const level = status === STATUS.BLOCK && isEnforced(map) ? 'block' : 'warn';
      result = { action: level, reason, status, message: capMessage([String(verdict.message ?? `${id} 檢查沒有通過。`)]) };
    }
  } catch (e) {
    const reason = e instanceof GithubUnavailable ? 'github-unavailable' : e?.timeout ? 'check-timeout' : 'check-error';
    result = { action: 'note', reason, status };
    logError(env, `check:${id}`, event, e);
  }
  writeDecision(env, id, event, result, check?.recordTool === true, Date.now() - startedAt);
  return result;
}

function writeDecision(env, id, event, result, recordTool = false, ms = null) {
  try {
    appendRecord(decisionLogPath(defaultLogDir(env), event?.session_id), {
      ...baseRecord(checkType(String(id)), event),
      check: String(id),
      status: result.status,
      reason: result.reason,
      action: result.action,
      // 執行毫秒數（#1346）：gate-stats 用它看每道檢查花多久。只記數字
      ...(Number.isFinite(ms) ? { ms: Math.max(0, Math.round(ms)) } : {}),
      // 檢查設 recordTool 時，紀錄多一個欄位：工具名稱（S1-01，#664）。只記名稱，不記工具的輸入。
      ...(recordTool && typeof event?.tool_name === 'string' ? { tool_name: event.tool_name.slice(0, 200) } : {}),
    });
  } catch {
    // 無處可記，放行
  }
}

function withTimeout(promise, ms) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`檢查逾時（${ms} ms）`), { timeout: true })), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}
