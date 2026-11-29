// 案件詳情頁「下一步」區塊的內容（MIL-184，ADR-0090）。純函式，client 與 server 都能引用。
// 每個案件狀態都要寫出下一步與負責人。業務規則（誰能做什麼）不在這裡，這裡只把既有的狀態翻成文字。
// 負責人寫組織，不寫個人姓名：案件的狀態不記錄目前輪到誰。簽署輪到誰看合約詳情。

import type { CaseState } from './cases';
import { RELEASE_ACTION_LABEL } from './labels/mandate-end-labels';
import { statusPresentation, type StatusTone } from './status-presentation';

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
}

const HOST = '主辦組織';

export function caseNextStep({ state, isHost, hasCurrentContract, mandateEnded = false }: CaseNextStepInput): CaseNextStep {
  const tone = statusPresentation('case', state).tone;
  const step = (headline: string, detail: string, toContract = false): CaseNextStep => ({
    headline,
    owner: HOST,
    detail,
    tone,
    linkToContract: toContract && isHost && hasCurrentContract,
  });
  // 委託已結束：業者不能再處理，下一步在屋主（MIL-246）。結算中的主辦組織仍能記錄系統外結算，用原本的文字
  if (mandateEnded) {
    const ended = mandateEndedStep(state, isHost, tone);
    if (ended) return ended;
  }
  // 別組織的成員沒有待辦，只看進度
  if (!isHost) {
    switch (state) {
      case 'draft':
        return step('等待主辦組織完成合約', '主辦組織送簽後，簽署人會收到通知。');
      case 'signing':
        return step('等待合約全員簽署', '簽署完成後，案件進入生效中。');
      case 'active':
        return step('租期進行中', '帳務與合約變動會記在案件事件。');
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
      return step('依期別登錄入帳', '租金與押金入帳在下方的帳務設定登錄。', true);
    case 'move_out':
      return step('完成退租點交', '點交完成後，案件進入結算中。', true);
    case 'settling':
      return step('在系統外完成結算後，到「系統外結算」記錄並結案', '押金與款項在系統外結算，系統不經手款項。記錄結算日與備註後，案件結案。');
    case 'terminated':
      return step('委託已終止', '沒有待辦事項。');
    case 'expired':
      return step('委託已到期', '需要續約時，建立新的委託管理案件。');
    case 'closed':
      return step('案件已結案', '沒有待辦事項。');
    case 'aborted':
      return step('案件已放棄', '沒有待辦事項。');
  }
}

/**
 * 委託已結束時的下一步。沒有對應的狀態或不需要改文字時回 null，由呼叫端用一般的文字。
 * 負責人寫「屋主」：委託結束後案件只有屋主能處理，主辦組織的管理員是代屋主結束。已結案沒有待辦，負責人照原本寫組織。
 */
function mandateEndedStep(state: CaseState, isHost: boolean, tone: StatusTone): CaseNextStep | null {
  const step = (headline: string, detail: string, owner = '屋主'): CaseNextStep => ({ headline, owner, detail, tone, linkToContract: false });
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
