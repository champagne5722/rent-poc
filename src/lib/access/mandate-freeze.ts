// 委託無效後的凍結規則（MIL-245，事實檔 3.2、T1、T3；例外清單由 #1594 收窄，ADR-0123）。純常數與純函式，沒有 I/O。
//
// 規則：代管租賃案件的經手方（受託人）在委託無效時，所有寫入動作一律拒絕。
// 委託無效的判定是 `registry.on_behalf_mandate` 回零列，載入者放進事實的 `onBehalf` 是 `null`。
// 不在案件上存旗標：續約生效後判定自動恢復，沒有第二個真相來源。
//
// 委託結束後案件由屋主經手，由屋主結束，所以業者不需要例外。唯一的例外是沒有屋主能接手的案件（屋主使用代辦帳號，不能登入）：
// 業者仍是經手方，由業者的管理員把案件結束。
//
// 只管經手方路徑。案件成員（承租人）的寫入不受影響：承租人報修、確認點交、補充紀錄照常收。

import type { CaseActionRule } from './actions/rules';

/**
 * 委託無效、而且沒有屋主能接手時（事實的 `withoutSuccessor`），業者仍能執行的寫入動作。每一個都是把案件結束的一步：
 *
 * - `case.close`：結算中的案件結案（MIL-243）。
 * - `case.release`：結束此案件（MIL-246），生效中與退租中。
 * - `contract.void`：撤回送簽（MIL-253）。合約在簽署中時要先撤回，才能放棄案件。
 * - `case.abandon`：放棄草稿或簽署中的案件（MIL-253）。
 *
 * 這裡存動作 ID 字串，不用 `ActionId` 型別，讓清單不依賴動作表的載入順序。
 * `decide-access.test.ts` 檢查清單裡的動作都在動作表，而且都是寫入動作。
 */
export const ENDING_ACTIONS_WITHOUT_SUCCESSOR: ReadonlySet<string> = new Set(['case.close', 'case.release', 'case.abandon', 'contract.void']);

/**
 * 這個動作在代管租賃案件的經手方路徑上，是不是必須有有效的委託。
 * 載入者用它決定要不要載入委託事實，`decideAccess` 用它決定要不要拒絕，兩邊必須是同一個判斷。
 */
export function requiresValidMandate(rule: CaseActionRule): boolean {
  return rule.effect === 'write';
}
