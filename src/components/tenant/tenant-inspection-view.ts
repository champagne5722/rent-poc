// 承租人「點交」分頁的判斷（MIL-141 畫面段 B）。純函式，沒有 I/O。
// 規則來源在伺服器：能不能確認、能不能補充由動作表決定，畫面只依案件狀態決定「顯示不顯示入口」。
// 伺服器仍然會再檢查一次，入口顯示錯了也不會寫入。

import type { CaseState } from '@/lib/cases';
import type { ConfirmationRow } from '@/components/inspection/InspectionReadView';
import type { InspectionKind } from '@/lib/labels/inspection-labels';
import { TENANT_INSPECTION_TEXT } from '@/lib/labels/tenant-inspection-labels';
import type { TenantCertificateStatus, TenantInspectionView } from '@/lib/tenant/views';

/** inspection.confirm 的案件狀態（src/lib/access/actions/move-out.ts）。結算中不能再確認。 */
export const CONFIRM_CASE_STATES: readonly string[] = ['active', 'move_out'];
/** inspection.supplement 的案件狀態（src/lib/access/actions/inspection.ts）。結算中仍能補充。 */
export const SUPPLEMENT_CASE_STATES: readonly string[] = ['active', 'move_out', 'settling'];
/** 結案後整個分頁唯讀（src/lib/access/actions/rules.ts 的 TERMINAL_CASE_STATES）。 */
const CLOSED_CASE_STATES: readonly string[] = ['closed', 'aborted', 'terminated', 'expired'];

export type CaseMode = 'open' | 'settling' | 'closed';

/** 分頁頂端要不要顯示案件狀態的提示。 */
export function caseModeOf(caseState: CaseState | string): CaseMode {
  if (CLOSED_CASE_STATES.includes(caseState)) return 'closed';
  return caseState === 'settling' ? 'settling' : 'open';
}

export const iHaveConfirmed = (view: Pick<TenantInspectionView, 'confirmations'>): boolean => view.confirmations.some((c) => c.isMe);

/** 這份紀錄現在有沒有「確認」的入口：案件在生效中或退租中、紀錄待確認、而且我還沒確認。 */
export function canConfirm(view: TenantInspectionView, caseState: string): boolean {
  return CONFIRM_CASE_STATES.includes(caseState) && view.record.state === 'pending_lessee_confirmation' && !iHaveConfirmed(view);
}

/** 這份紀錄現在有沒有「新增補充紀錄」的入口。承租人讀不到草稿，所以草稿一律沒有。 */
export function canSupplement(view: TenantInspectionView, caseState: string): boolean {
  return SUPPLEMENT_CASE_STATES.includes(caseState) && view.record.state !== 'draft';
}

/** 分頁標籤上「待確認」的標示：有任何一份紀錄在等我確認。 */
export function hasPendingForMe(views: readonly TenantInspectionView[], caseState: string): boolean {
  return views.some((v) => canConfirm(v, caseState));
}

export const inspectionOfKind = (views: readonly TenantInspectionView[], kind: InspectionKind): TenantInspectionView | undefined => views.find((v) => v.record.kind === kind);

/** 這份點交紀錄最新的一列證明。承租人只讀得到已送簽的，沒有時是 null。 */
export const certificateOfInspection = (certificates: readonly TenantCertificateStatus[], inspectionId: string): TenantCertificateStatus | null =>
  certificates.find((c) => c.inspectionId === inspectionId) ?? null;

/**
 * 確認進度的每一列。API 只回已確認的人，而且沒有別人的 party ID，所以尚未確認的人用數量推：
 * 我還沒確認就加一列「你」，其餘的人數（必須確認的人數減已確認的人數減我）每人一列「其他承租人」。
 */
export function confirmationRowsOf(view: TenantInspectionView, myRelation: 'lessee' | 'co_lessee'): ConfirmationRow[] {
  const confirmed: ConfirmationRow[] = view.confirmations.map((c, index) => ({
    key: `confirmed-${index}`,
    name: c.partyName,
    relation: c.relation,
    confirmedAt: c.confirmedAt,
    isMe: c.isMe,
  }));
  const mine = iHaveConfirmed(view);
  const rows = [...confirmed];
  if (!mine) rows.push({ key: 'me-pending', name: TENANT_INSPECTION_TEXT.myPendingName, relation: myRelation, confirmedAt: null });
  const others = Math.max(0, view.progress.requiredCount - view.progress.confirmedCount - (mine ? 0 : 1));
  for (let i = 0; i < others; i += 1) {
    rows.push({ key: `other-pending-${i}`, name: TENANT_INSPECTION_TEXT.otherPendingName, relation: null, confirmedAt: null });
  }
  return rows;
}

/**
 * 待承租人確認的紀錄上方的說明。我能確認時請我看過再確認，其他情況說明為什麼沒有確認的入口。
 * 只用在待確認的紀錄。
 */
export function waitingDetailOf(view: TenantInspectionView, caseState: string): string {
  if (canConfirm(view, caseState)) return TENANT_INSPECTION_TEXT.waitingDetail;
  if (iHaveConfirmed(view)) return TENANT_INSPECTION_TEXT.waitingMineDone;
  return caseModeOf(caseState) === 'closed' ? TENANT_INSPECTION_TEXT.waitingClosed : TENANT_INSPECTION_TEXT.waitingSettling;
}
