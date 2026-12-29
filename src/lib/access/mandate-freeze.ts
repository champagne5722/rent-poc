// 委託無效後的凍結規則（MIL-245，事實檔 3.2、T1、T3）。純常數與純函式，沒有 I/O。
//
// 規則：代管租賃案件的主辦組織（受託人）在委託無效時，所有寫入動作一律拒絕，除了下面的例外清單。
// 委託無效的判定是 `registry.on_behalf_mandate` 回零列，載入者放進事實的 `onBehalf` 是 `null`。
// 不在案件上存旗標：續約生效後判定自動恢復，沒有第二個真相來源。
//
// 這條規則補上原本的漏洞：不查委託的寫入動作（`case_member.manage`、`repair.forward`、
// `contract.draft_send` 等）在委託終止後仍通過，舊業者還能改承租人的 email。
//
// 只管主辦組織路徑。案件成員（屋主、承租人）的寫入不受影響：承租人報修、確認點交、補充紀錄照常收。

import type { CaseActionRule } from './actions/rules';

/**
 * 委託無效時仍然允許主辦組織執行的寫入動作。
 *
 * - `case.close`：結算中的案件仍要能結案（MIL-243）。
 * - `case.release`：結束此案件（MIL-246）。委託無效的案件主辦組織的管理員也要能結束。
 * - `case.abandon`：放棄草稿或簽署中的案件（MIL-253）。委託無效後，草稿的代管租賃案件要有出口。
 * - `contract.void`：撤回送簽（MIL-253）。合約在簽署中時要先撤回，才能放棄案件。
 * - `ledger.cancel_periods_for_owner`：代使用代辦帳號、不能登入的屋主取消應收期別（#1784）。不先取消就結不了案，而屋主按不到。
 *   只有這幾個動作是新增的例外。其餘寫入（送簽、複製為新草稿、案件成員、點交、報修等）在委託無效時仍然被拒。
 *
 * 這裡存動作 ID 字串，不用 `ActionId` 型別，讓清單不依賴動作表的載入順序。
 * `decide-access.test.ts` 檢查清單裡的動作都在動作表，而且都是寫入動作。
 * 讀取動作不需要列在這裡，凍結只管寫入。
 */
export const MANDATE_FREEZE_EXEMPT_ACTIONS: ReadonlySet<string> = new Set(['case.close', 'case.release', 'case.abandon', 'contract.void', 'ledger.cancel_periods_for_owner']);

/**
 * 這個動作在代管租賃案件的主辦組織路徑上，是不是必須有有效的委託。
 * 載入者用它決定要不要載入委託事實，`decideAccess` 用它決定要不要拒絕，兩邊必須是同一個判斷。
 */
export function requiresValidMandate(action: string, rule: CaseActionRule): boolean {
  return rule.effect === 'write' && !MANDATE_FREEZE_EXEMPT_ACTIONS.has(action);
}
