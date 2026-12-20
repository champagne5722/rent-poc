// 退租點交畫面的判斷（MIL-136 畫面段）。純函式，沒有 I/O。
// 規則來源在伺服器：能不能標記視為完成看 demand.canDeemCompleted，畫面不另判斷是否逾期。這裡只決定顯示什麼文字。

import { caseRuleVariantOf, type StatutoryCaseKind } from '@/lib/cases';
import type { BusinessType } from '@/lib/cases';
import type { InspectionView } from '@/lib/inspection-records/types';
import { MOVE_OUT_TEXT } from '@/lib/labels/inspection-labels';
import { moveOutAwaitsCertificate } from '@/lib/tenancy-records/settling';

/**
 * 全部承租人確認之後，案件要不要等點交證明完成才進結算中。
 * 租賃代管、包租與轉租案件要等（條例第 32 條第 1 項第 4 款）。租賃自管案件不用。
 * 案件種類與業務類型不一致時不猜，回 false，畫面照案件狀態顯示。
 */
export function awaitsCertificate(caseKind: string, businessType: string | null): boolean {
  try {
    return moveOutAwaitsCertificate(caseRuleVariantOf({ caseKind: caseKind as StatutoryCaseKind, businessType: businessType as BusinessType | null }));
  } catch {
    return false;
  }
}

/**
 * 案件有沒有點交證明（MIL-138 畫面段）。與「退租後要不要等點交證明」是同一條規則：租賃代管、包租與轉租案件有，租賃自管與委託管理案件沒有。
 * 入住點交與退租點交都用它決定要不要顯示證明區塊。
 */
export const hasCertificate = awaitsCertificate;

/** 退租點交已送出就不能取消退租。沒有退租點交或還是草稿時能取消。 */
/** 退租點交已確認或視為完成時不能取消退租。草稿與待承租人確認都能取消（R10，ADR-0016 決議 7）。 */
export const isCancelBlocked = (moveOut: InspectionView | undefined): boolean =>
  moveOut !== undefined && (moveOut.record.state === 'confirmed' || moveOut.record.state === 'deemed_completed');

export interface DeemState {
  enabled: boolean;
  /** 不能按時寫在按鈕旁的原因。能按時是 null。 */
  reason: string | null;
}

export function deemState(demand: InspectionView['demand']): DeemState {
  if (demand.canDeemCompleted) return { enabled: true, reason: null };
  if (demand.notices.length === 0) return { enabled: false, reason: MOVE_OUT_TEXT.deemBlockedNoNotice };
  if (!demand.deadlinePassed && demand.latestDeadlineOn) return { enabled: false, reason: MOVE_OUT_TEXT.deemBlockedNotDue(demand.latestDeadlineOn) };
  return { enabled: false, reason: MOVE_OUT_TEXT.deemBlockedOther };
}

/** 度數的顯示。 */
export const meterReading = (value: number | null): string => (value === null ? '未填' : `${value} 度`);

export function deltaText(delta: number): string {
  const sign = delta > 0 ? '+' : delta < 0 ? '-' : '';
  return `${sign}${Math.abs(delta)} 度`;
}
