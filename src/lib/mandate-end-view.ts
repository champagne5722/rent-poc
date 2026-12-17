// 案件詳情裡「終止委託」「結束此案件」與屋主結算的顯示條件（MIL-245、MIL-246 畫面段）。純函式，client 與 server 都能引用。
// 這裡只決定畫面要不要顯示入口。寫入的 route 另有自己的授權與狀態檢查，不靠這裡。

import type { CaseState } from './cases';

export interface MandateEndViewInput {
  caseKind: string;
  businessType: string | null;
  state: CaseState;
  /** 目前的組織是案件的主辦組織。 */
  isHost: boolean;
  canTerminate: boolean;
  canRelease: boolean;
  /** 代管租賃案件的委託已無效。必須是在案件所在的組織脈絡內判定的結果。 */
  mandateEnded: boolean;
  /**
   * 包租案件屋主端的「結束此案件」旗標（`CaseDetailData.masterLeaseRelease`，MIL-257）。`null` 表示這個人在這個案件沒有這個動作。
   * 沒傳時視為 `null`，代管租賃的呼叫端不受影響。
   */
  masterLeaseRelease?: MasterLeaseReleaseFlag | null;
}

/** 包租案件能不能結束：`ok` 可以，其餘兩個是不能結束的原因。 */
export type MasterLeaseReleaseFlag = 'ok' | 'term_not_ended' | 'sublease_in_progress';

const MASTER_LEASE_RELEASE_STATES: readonly CaseState[] = ['active', 'move_out', 'settling'];

const isManagedLease = (i: Pick<MandateEndViewInput, 'caseKind' | 'businessType'>) => i.caseKind === 'lease' && i.businessType === 'managed';

/** 「終止委託」區段：委託管理案件在生效中，而且使用者有 `mandate.terminate` 的權限。 */
export function showTerminatePanel(input: MandateEndViewInput): boolean {
  return (input.caseKind === 'management' || input.caseKind === 'letting_mandate') && input.state === 'active' && input.canTerminate;
}

/**
 * 「結束此案件」區段的樣子。
 * - `owner`：屋主頁。有 `case.release` 的權限才顯示，附「結束此案件」。
 * - `host`：主辦組織頁。顯示「委託已結束，待屋主處理」。只有有權限的人（管理員）另有按鈕。
 * - `owner_master_lease`：包租案件的屋主頁（MIL-257）。`blocked` 是 `null` 時附「結束此案件」，其他兩個值只寫原因，不畫按鈕。
 * - `null`：不顯示。條件是代管租賃案件、生效中或退租中、委託已無效。
 */
export type ReleaseView =
  | { mode: 'owner' }
  | { mode: 'host'; canRelease: boolean }
  | { mode: 'owner_master_lease'; blocked: null | 'term_not_ended' | 'sublease_in_progress' }
  | null;

export function releasePanelView(input: MandateEndViewInput): ReleaseView {
  // 包租案件：只給屋主（不是主辦組織），而且資料段回了旗標。業者的頁面不顯示
  if (input.caseKind === 'master_lease') {
    const flag = input.masterLeaseRelease ?? null;
    if (input.isHost || flag === null || !MASTER_LEASE_RELEASE_STATES.includes(input.state)) return null;
    return { mode: 'owner_master_lease', blocked: flag === 'ok' ? null : flag };
  }
  if (!isManagedLease(input) || !input.mandateEnded) return null;
  if (input.state !== 'active' && input.state !== 'move_out') return null;
  if (input.isHost) return { mode: 'host', canRelease: input.canRelease };
  return input.canRelease ? { mode: 'owner' } : null;
}

/**
 * 屋主頁是否放「系統外結算」區段。主辦組織頁的條件原本就在 CaseDetail。
 * 條件：代管租賃案件在結算中、委託已無效。區段自己讀 GET 的 `meta.canClose`，那裡再判定一次。
 */
export function showOwnerSettlement(input: MandateEndViewInput): boolean {
  return !input.isHost && isManagedLease(input) && input.state === 'settling' && input.mandateEnded;
}

/** 頁首的「唯讀」標籤：頁上有能操作的區段時改成「檢視」。 */
export function hasActionableSection(input: MandateEndViewInput): boolean {
  const release = releasePanelView(input);
  return showTerminatePanel(input) || showOwnerSettlement(input) || release?.mode === 'owner' || (release?.mode === 'owner_master_lease' && release.blocked === null);
}
