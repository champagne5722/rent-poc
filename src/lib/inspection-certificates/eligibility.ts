import { COMPLETED_HANDOVER_RECORD_STATES, isHandoverRecordCompleted, type HandoverRecordState } from '../tenancy-records';

// 哪些點交紀錄的狀態能產出點交證明（MIL-138 段二決定 2）。集中放在這一個常數。
//
// 已確認（`confirmed`，全部承租人確認）與「視為完成」（`deemed_completed`，條例第 12 條第 1 項，出租人依催告標記，
// MIL-136 資料段 migration 0110_inspections_and_repairs）。兩者在 MIL-136 以 `COMPLETED_HANDOVER_RECORD_STATES` 定義，這裡直接引用，
// 之後新增完成狀態時只改那一處。
// 資料庫那一側（migration 0110_inspections_and_repairs 的插入觸發器）只擋草稿與待承租人確認，新的完成狀態不必再改 migration。
export const CERTIFIABLE_INSPECTION_STATES: readonly HandoverRecordState[] = COMPLETED_HANDOVER_RECORD_STATES;

export function isCertifiableInspectionState(state: HandoverRecordState): boolean {
  return isHandoverRecordCompleted(state);
}
