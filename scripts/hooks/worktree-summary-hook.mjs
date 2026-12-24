// SessionStart 掛鉤：有「可清」的工作資料夾時，在開場內容放一行摘要（#1019）。
// 只放一行，不放整份清單；沒有可清的東西就不輸出。
// 不查 GitHub、不 fetch、不問 docker、不移除任何東西。
// 永遠結束碼 0：出錯、逾時、不是 git repo 都不輸出，不擋開對話。settings.json 另設逾時。
import { fileURLToPath } from 'node:url';
import fs from 'node:fs';

import { collect } from './worktree-sweep.mjs';

// 整體預算（毫秒）。超過後不再做昂貴的檢查，只用已查到的結果；settings.json 的逾時是 10 秒。
export const BUDGET_MS = 6000;

/** 回傳一行摘要；沒有可清的東西時回傳空字串。出錯時丟出例外（由 runHook 接住）。 */
export function buildSummary(deps = {}, budgetMs = BUDGET_MS) {
  const data = collect(deps, { quick: true, onlyWorktrees: true, deadline: (deps.now ?? Date.now)() + budgetMs });
  const n = data.worktrees.filter((w) => w.cleanable).length;
  if (n === 0) return '';
  return `[工作資料夾] 有 ${n} 個工作資料夾符合清理條件（已併入 dev、乾淨、沒有行程）。程式不會自動移除。看清單：npm run worktree:list；只清自己用的：在使用那個工作資料夾的對話結束後，從主工作目錄執行 npm run worktree:clean -- <路徑>，不得清別的對話的工作資料夾。`;
}

/** 執行掛鉤。回傳結束碼（永遠 0）。out.write 收輸出的字串。 */
export function runHook(deps = {}, out = process.stdout) {
  try {
    const s = buildSummary(deps);
    if (s) out.write(JSON.stringify({ hookSpecificOutput: { hookEventName: 'SessionStart', additionalContext: s } }));
  } catch {
    // 出錯時不輸出，不擋開對話。
  }
  return 0;
}

if (process.argv[1] && fs.existsSync(process.argv[1]) && fs.realpathSync.native(process.argv[1]) === fs.realpathSync.native(fileURLToPath(import.meta.url))) {
  process.exitCode = runHook();
}
