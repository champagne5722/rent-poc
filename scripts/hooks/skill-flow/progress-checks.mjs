// S2-01：專案進度的檢查（#677，規格 #658）。
// 條件：最近一次寫入進度表的摘要值，必須等於 progress-sheet.mjs 現在算出的摘要值。不相等就是過期。
// 只在這個回合有「產品相關」的觸發時查（#720）。五種觸發：開票、關票、送出定案留言、合併 PR、工人回報完成（PROGRESS_TRIGGERS）。
// 產品相關的判斷在 progress-trigger.mjs：票是功能清單的規格票或它的直接子票，PR 改到後台程式。只改工作環境的回合不查。
// 查不到 GitHub 時丟 GithubUnavailable，由 runCheck 放行並留紀錄。
import { GithubUnavailable } from './check-lib.mjs';
import { compareProgress } from './progress-sheet.mjs';
import { PROGRESS_TRIGGER_KINDS, describeTrigger, findProductTrigger } from './progress-trigger.mjs';

export { PROGRESS_TRIGGER_KINDS };

const FIX = '補法：執行 `node scripts/hooks/skill-flow/progress-sheet.mjs`，把輸出的 payload（只改 base）用 Claude Docs 連接器的 update 寫進「rent-poc 專案管理」，說明在 docs/agents/pm-dashboard.md。';

/**
 * 判斷：回傳 { violation, reason, message? }。records 是這個對話的紀錄。
 * 沒有任何觸發時不查（reason no-trigger），觸發都不是產品相關時也不查（no-product-trigger）。
 * 查上層票或 PR 的檔連不上 GitHub 時丟 GithubUnavailable。
 */
export async function judgeProgress({ records, deps, head = '' }) {
  const stats = {};
  const trigger = await findProductTrigger(records, deps, stats);
  if (!trigger) return { violation: false, reason: stats.triggers > 0 ? 'no-product-trigger' : 'no-trigger' };
  const r = await compareProgress(deps);
  if (r.state === 'unavailable') throw new GithubUnavailable();
  if (r.state === 'ok') return { violation: false, reason: 'digest-match' };
  const what = r.state === 'no-write' ? '還沒有寫入進度表的紀錄' : '最近一次寫入進度表的摘要值，和票現在算出的不同（進度表過期）';
  return { violation: true, reason: r.state, message: `${head}專案進度被擋下：${what}。產品相關的觸發：${describeTrigger(trigger)}。${FIX}` };
}

/** 獨立的 S2-01 檢查。deps 可注入：readList、fetchFacts。stop-checks.mjs 在 S2-01 是 block 時改由 S1-06 的專案進度列擋下，避免同一件事擋兩次。 */
export function createProgressCheck(deps = {}) {
  return {
    id: 'S2-01',
    evaluate: async (event, ctx) => {
      if (event?.hook_event_name !== 'Stop' || event.agent_id || event.turn_end === false) return { violation: false, reason: 'not-applicable' };
      const v = await judgeProgress({ records: ctx.records(), deps: { ...deps, logDir: ctx.logDir, cwd: event.cwd }, head: '' });
      return v.violation ? { ...v, message: `S2-01 ${v.message}` } : v;
    },
  };
}
