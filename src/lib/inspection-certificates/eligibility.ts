import type { HandoverRecordState } from '../tenancy-records';

// 哪些點交紀錄的狀態能產出點交證明（MIL-138 段二決定 2）。集中放在這一個常數。
//
// 現在只有 `confirmed`：全部承租人確認，紀錄不可變。
// 條例第 12 條第 1 項「經催告仍不會同，視為完成點交」的新狀態由 MIL-136 資料段（migration 0110）新增。
// 併 origin/dev 時，把它新增的狀態值加進這個陣列，並同步 `HandoverRecordState`。
// 資料庫那一側（migration 0111 的插入觸發器）只擋草稿與待承租人確認，新的完成狀態不必再改 migration。
export const CERTIFIABLE_INSPECTION_STATES: readonly HandoverRecordState[] = ['confirmed'];

export function isCertifiableInspectionState(state: HandoverRecordState): boolean {
  return CERTIFIABLE_INSPECTION_STATES.includes(state);
}
