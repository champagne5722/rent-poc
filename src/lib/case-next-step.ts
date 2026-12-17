// 案件詳情頁「下一步」區塊的內容（MIL-184，ADR-0090）。純函式，client 與 server 都能引用。
// 每個案件狀態都要寫出下一步與負責人。業務規則（誰能做什麼）不在這裡，這裡只把既有的狀態翻成文字。
// 負責人寫組織，不寫個人姓名：案件的狀態不記錄目前輪到誰。簽署輪到誰看合約詳情。

import { isEntrustmentCaseKind, type CaseState } from './cases';
import type { StatutoryCaseKind } from './cases/case-kind';
import type { BusinessType } from './cases/transitions';
import { CASE_RELEASE_TEXT, RELEASE_ACTION_LABEL } from './labels/mandate-end-labels';
import type { MasterLeaseReleaseFlag } from './mandate-end-view';
import { statusPresentation, type StatusTone } from './status-presentation';
import { CASE_TAB, CASE_TAB_LABEL, type CaseTabKey } from './case-detail-tabs';

export interface CaseNextStepInput {
  state: CaseState;
  /** 目前的組織是案件的主辦組織。別組織的成員只看得到進度，沒有待辦。 */
  isHost: boolean;
  /** 案件有目前合約。後繼案件與草稿被刪的案件沒有。 */
  hasCurrentContract: boolean;
  /**
   * 代管租賃案件的委託已無效（`CaseDetailData.mandateEnded`，MIL-246 畫面段）。沒傳或 false 時與原本相同。
   * 只在生效中、退租中、結算中與已結案時有意義，其他狀態的文字不變。
   */
  mandateEnded?: boolean;
  /** 案件種類。沒傳時生效中的文字用中性的「合約生效中」（MIL-263 段二）。 */
  caseKind?: StatutoryCaseKind;
  /** 租賃案件的業務類型。只用來判斷結案後要不要放「前往物件」。 */
  businessType?: BusinessType | null;
  /** 案件的物件 ID。空值或沒傳時不放「前往物件」。屋主端與承租人端呼叫時不傳，沒有物件頁。 */
  propertyId?: string | null;
  /**
   * 包租案件屋主端的「結束此案件」旗標（`CaseDetailData.masterLeaseRelease`，MIL-257）。
   * 只改屋主（不是主辦組織）在包租案件生效中、退租中與結算中的文字。沒傳或 null 時與原本相同。
   */
  masterLeaseRelease?: MasterLeaseReleaseFlag | null;
  /**
   * 目前的使用者看得到「終止委託」區段（`showTerminatePanel` 的結果）。只影響委託管理案件生效中的說明。
   * 沒傳或 false 時，說明不提「終止委託」，因為使用者找不到那個區段。
   */
  canTerminateMandate?: boolean;
  /**
   * 目前的畫面能操作（不是屋主的唯讀版本）。只影響生效中的說明：唯讀時說明改成「查看」，不叫人按發起退租（#260）。
   * 沒傳或 true 時與原本相同。
   */
  canOperate?: boolean;
}

export interface CaseNextStep {
  /** 下一步要做的事，一句話。 */
  headline: string;
  /** 負責人。 */
  owner: string;
  /** 補充說明。 */
  detail: string;
  /** 色調沿用狀態呈現表。 */
  tone: StatusTone;
  /** 下一步在合約頁處理時為 true，畫面放前往目前合約的連結。 */
  linkToContract: boolean;
  /**
   * 下一步要回物件頁時為 true，畫面放前往物件的連結（MIL-263 段二）。
   * 只在主辦組織的自管租賃案件已結案時為 true。代管、委託管理、包租與轉租結案後，業者可能已讀不到物件。
   */
  linkToProperty: boolean;
  /**
   * 下一步的說明指向案件詳情頁的某個頁籤時填頁籤的網址值，畫面放前往那個頁籤的入口（#260）。其他情況是 null。
   * 目前只有主辦組織在生效中：租賃類案件指向點交與修繕，委託管理案件指向概況（終止委託在概況的最後）。
   */
  linkToTab: CaseTabKey | null;
}

const HOST = '主辦組織';

export function caseNextStep({ state, isHost, hasCurrentContract, mandateEnded = false, caseKind, businessType, propertyId, masterLeaseRelease = null, canTerminateMandate = false, canOperate = true }: CaseNextStepInput): CaseNextStep {
  const tone = statusPresentation('case', state).tone;
  const step = (headline: string, detail: string, toContract = false): CaseNextStep => ({
    headline,
    owner: HOST,
    detail,
    tone,
    linkToContract: toContract && isHost && hasCurrentContract,
    linkToProperty: false,
    linkToTab: null,
  });
  // 委託已結束：業者不能再處理，下一步在屋主（MIL-246）。結算中的主辦組織仍能記錄系統外結算，用原本的文字
  if (mandateEnded) {
    const ended = mandateEndedStep(state, isHost, tone);
    if (ended) return ended;
  }
  // 包租案件的屋主：租期已屆滿時下一步在屋主，底下還有轉租案件時等業者（MIL-257）
  if (!isHost && caseKind === 'master_lease') {
    const release = masterLeaseOwnerStep(state, masterLeaseRelease, tone);
    if (release) return release;
  }
  // 別組織的成員沒有待辦，只看進度
  if (!isHost) {
    switch (state) {
      case 'draft':
        return step('等待主辦組織完成合約', '主辦組織送簽後，簽署人會收到通知。');
      case 'signing':
        return step('等待合約全員簽署', '簽署完成後，案件進入生效中。');
      case 'active':
        // 委託管理案件沒有租期，用「委託進行中」，與主辦組織的標題一致（#260）
        return caseKind !== undefined && isEntrustmentCaseKind(caseKind) ? step('委託進行中', '合約變動會記在案件事件。') : step('租期進行中', '帳務與合約變動會記在案件事件。');
      case 'move_out':
      case 'settling':
        return step('退租處理中', '主辦組織完成點交與結算後，案件結案。');
      default:
        return step('案件已結束', '沒有待辦事項。');
    }
  }
  switch (state) {
    case 'draft':
      return step('完成合約欄位與簽署區後送簽', '草稿在合約頁編輯與送簽。', true);
    case 'signing':
      return step('等待合約全員簽署', '輪到哪一位簽署人，看目前合約的簽署進度。', true);
    case 'active':
      return activeHostStep(caseKind, canTerminateMandate, canOperate, step);
    case 'move_out':
      return { ...step('完成退租點交', '點交完成後，案件進入結算中。', true), linkToTab: CASE_TAB.handover };
    case 'settling':
      return { ...step('在系統外完成結算後，到「系統外結算」記錄並結案', '押金與款項在系統外結算，系統不經手款項。記錄結算日與備註後，案件結案。'), linkToTab: CASE_TAB.settlement };
    case 'terminated':
      return step('委託已終止', '沒有待辦事項。');
    case 'expired':
      return step('委託已到期', caseKind === 'letting_mandate' ? '需要續約時，建立新的委託租賃案件。' : '需要續約時，建立新的委託管理案件。');
    case 'closed': {
      const closed = step('案件已結案', '沒有待辦事項。');
      // 只有自管租賃放前往物件：其他種類結案後，業者可能已讀不到物件（MIL-263 段二）
      closed.linkToProperty = caseKind === 'lease' && businessType === 'self_managed' && Boolean(propertyId);
      return closed;
    }
    case 'aborted':
      return step('案件已放棄', '沒有待辦事項。');
  }
}

/** 主辦組織在生效中的下一步。這一階段不做金流，文字不提入帳與帳務（MIL-263 段二）。說明要寫出下一步從哪個頁籤開始（#260）。 */
function activeHostStep(caseKind: StatutoryCaseKind | undefined, canTerminateMandate: boolean, canOperate: boolean, step: (headline: string, detail: string, toContract?: boolean) => CaseNextStep): CaseNextStep {
  const withTab = (result: CaseNextStep, tab: CaseTabKey): CaseNextStep => ({ ...result, linkToTab: tab });
  switch (caseKind) {
    case 'management':
    case 'letting_mandate':
      // 「終止委託」區段只給有權限的人。沒有權限的成員找不到區段，說明不提它
      return canTerminateMandate
        ? withTab(step('委託進行中', `要終止委託時，到「${CASE_TAB_LABEL.overview}」頁籤最下方的「終止委託」。`, true), CASE_TAB.overview)
        : step('委託進行中', '沒有待辦事項。', true);
    case 'lease':
    case 'master_lease':
    case 'sublease':
      return withTab(
        step('租期進行中', canOperate ? `要退租時，到「${CASE_TAB_LABEL.handover}」頁籤按「發起退租」。` : `修繕與點交紀錄，在「${CASE_TAB_LABEL.handover}」頁籤查看。`, true),
        CASE_TAB.handover,
      );
    default:
      return withTab(step('合約生效中', `修繕與點交紀錄，在「${CASE_TAB_LABEL.handover}」頁籤處理。`, true), CASE_TAB.handover);
  }
}

/**
 * 委託已結束時的下一步。沒有對應的狀態或不需要改文字時回 null，由呼叫端用一般的文字。
 * 負責人寫「屋主」：委託結束後案件只有屋主能處理，主辦組織的管理員是代屋主結束。已結案沒有待辦，負責人照原本寫組織。
 */
function mandateEndedStep(state: CaseState, isHost: boolean, tone: StatusTone): CaseNextStep | null {
  const step = (headline: string, detail: string, owner = '屋主'): CaseNextStep => ({ headline, owner, detail, tone, linkToContract: false, linkToProperty: false, linkToTab: null });
  switch (state) {
    case 'active':
    case 'move_out':
      return isHost
        ? step('委託已結束，待屋主處理', `業者不能再處理這個案件。屋主按「${RELEASE_ACTION_LABEL}」後案件結案，屋主不上線時管理員也能結束。`)
        : step(`委託已結束，請${RELEASE_ACTION_LABEL}`, '業者不能再處理這個案件。結束後案件唯讀，要繼續管理時從物件建立新的租賃案件。');
    case 'settling':
      // 主辦組織仍然能記錄結算，維持原本的文字
      return isHost ? null : step('委託已結束，請在系統外完成結算後記錄並結案', '押金與款項在系統外結算，系統不經手款項。記錄結算日與備註後，案件結案。');
    case 'closed':
      return step('案件已結案', '要在平台繼續管理時，從物件建立新的租賃案件。', HOST);
    default:
      return null;
  }
}

/**
 * 包租案件屋主的下一步（MIL-257）。旗標 `ok`：租期已屆滿，屋主能結束。`sublease_in_progress`：等業者處理轉租案件。
 * 租期未屆滿（`term_not_ended`）、沒有旗標與其他狀態回 null，用一般的文字。不顯示轉租案件的任何細節。
 */
function masterLeaseOwnerStep(state: CaseState, flag: MasterLeaseReleaseFlag | null, tone: StatusTone): CaseNextStep | null {
  if (state !== 'active' && state !== 'move_out' && state !== 'settling') return null;
  const step = (headline: string, detail: string, owner: string): CaseNextStep => ({ headline, owner, detail, tone, linkToContract: false, linkToProperty: false, linkToTab: null });
  if (flag === 'ok') return step('租期已屆滿', `可以按下方的「${RELEASE_ACTION_LABEL}」記錄案件結束。`, '屋主');
  if (flag === 'sublease_in_progress') return step('等業者處理轉租案件', CASE_RELEASE_TEXT.masterLeaseSubleaseInProgress, HOST);
  return null;
}
