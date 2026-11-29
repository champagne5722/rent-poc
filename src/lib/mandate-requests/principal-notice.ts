// 「申請送出者資料告知」的畫面規則（MIL-210 畫面段，個資法第 8 條第 1 項）。純函式與固定文字，沒有 I/O。
// 告知全文由 GET /api/mandate-requests/[id]/principal-notice 回傳，文字與版本在 src/lib/consent/notices.ts，畫面照原文顯示，不改字。
// 兩個用法：
// - 送出前：屋主在送出步驟同意目前版本，才能送出申請（submit route 沒同意回 409 principal_notice_required）。
// - 補同意：MIL-239 之前送出的申請沒有告知版本，業者讀不到委託人，由送出者補同意。
// `agreed` 只表示呼叫者本人同意過目前版本。「不同意」不會回傳，只在本頁的操作期間記著。
// 業者端不得匯入這個檔。

import type { OwnerMandateRequest } from '../types';
import { PRINCIPAL_NOTICE_REQUIRED_MESSAGE } from './messages';

/** submit route 在屋主沒同意告知時回的錯誤碼。 */
export const PRINCIPAL_NOTICE_REQUIRED_CODE = 'principal_notice_required';

/** GET 與 POST principal-notice 回的 `data`。 */
export interface PrincipalNoticeState {
  notice_type: string;
  version: number;
  title: string;
  text: string;
  /** 呼叫者本人是否同意了目前版本。 */
  agreed: boolean;
}

export type NoticeDecision = 'agree' | 'object';

/** 屋主在這一頁對告知按了哪個鍵。none 是還沒按。 */
export type NoticeAnswer = 'none' | NoticeDecision;

/** 從 API 回應取出告知狀態。形狀不對回 null。 */
export function parseNoticeResponse(json: unknown): PrincipalNoticeState | null {
  const data = (json as { data?: Partial<PrincipalNoticeState> } | null)?.data;
  if (!data || typeof data.title !== 'string' || typeof data.text !== 'string' || typeof data.agreed !== 'boolean' || typeof data.version !== 'number') return null;
  return { notice_type: typeof data.notice_type === 'string' ? data.notice_type : '', version: data.version, title: data.title, text: data.text, agreed: data.agreed };
}

/** 送出申請的 409 是不是「還沒同意告知」。是的話，畫面要重新讀告知狀態並顯示告知區塊。 */
export function principalNoticeRequired(code: string | undefined): boolean {
  return code === PRINCIPAL_NOTICE_REQUIRED_CODE;
}

// 送出前 -------------------------------------------------------------------------------------------------------------

export const NOTICE_SECTION_TITLE = '申請送出者資料告知';
export const NOTICE_SECTION_DESCRIPTION = '送出申請前，請先閱讀這份告知，並選擇同意或不同意。';
export const NOTICE_AGREE_LABEL = '同意';
export const NOTICE_OBJECT_LABEL = '不同意';
export const NOTICE_LOADING_TEXT = '載入告知中';
export const NOTICE_LOAD_FAILED_TEXT = '讀不到告知。請重新整理頁面後再試。';
export const NOTICE_AGREED_TEXT = '你已同意這份告知。';
export const NOTICE_SUBMIT_OBJECTED_TEXT = '你不同意時，本平台不會送出你的申請。要送出時，請改按「同意」。';
export const NOTICE_VIEWER_TEXT = '你的身分只能查看，不能對這份告知表態。請由組織的管理員或成員閱讀並同意後再送出。';
export const NOTICE_SAVE_FAILED_TEXT = '網路發生問題。請檢查連線後再按一次。';

/**
 * 送出步驟的告知階段：
 * - viewer：身分不能表態。
 * - loading：還沒讀到告知。
 * - failed：讀不到告知。
 * - ask：還沒同意。
 * - agreed：已同意。
 * - objected：本頁剛按了「不同意」。
 */
export type SubmitNoticePhase = 'viewer' | 'loading' | 'failed' | 'ask' | 'agreed' | 'objected';

export function submitNoticePhase(input: { canConsent: boolean; state: PrincipalNoticeState | null; loadFailed: boolean; answer: NoticeAnswer }): SubmitNoticePhase {
  if (!input.canConsent) return 'viewer';
  if (input.answer === 'agree') return 'agreed';
  if (input.answer === 'object') return 'objected';
  if (input.state) return input.state.agreed ? 'agreed' : 'ask';
  return input.loadFailed ? 'failed' : 'loading';
}

/** 只有同意之後才能送出。 */
export const noticeAllowsSubmit = (phase: SubmitNoticePhase): boolean => phase === 'agreed';

/** 「送出申請」停用時，旁邊的說明。已同意時是 null。 */
export function submitNoticeHint(phase: SubmitNoticePhase): string | null {
  switch (phase) {
    case 'agreed':
      return null;
    case 'ask':
      return PRINCIPAL_NOTICE_REQUIRED_MESSAGE;
    case 'objected':
      return NOTICE_SUBMIT_OBJECTED_TEXT;
    case 'viewer':
      return NOTICE_VIEWER_TEXT;
    case 'failed':
      return NOTICE_LOAD_FAILED_TEXT;
    case 'loading':
      return NOTICE_LOADING_TEXT;
  }
}

// 補同意 -------------------------------------------------------------------------------------------------------------

export const BACKFILL_TITLE = '申請送出者資料告知';
export const BACKFILL_DESCRIPTION = '這份申請送出時，系統沒有記錄你同意這份告知。同意後，業者才能讀到你的姓名與 email，擬定契約。';
export const BACKFILL_NOT_SUBMITTER_TEXT = '請由送出申請的人同意這份告知。同意後，業者才能讀到送出者的姓名與 email，擬定契約。';
export const BACKFILL_VIEWER_TEXT = '你的身分只能查看，不能對這份告知表態。請由送出申請的人同意。';
export const BACKFILL_AGREED_TEXT = '已記錄你的同意。業者現在能讀到你的姓名與 email。';

/** 補同意的畫面：hidden 不顯示，not_submitter 與 viewer 只有說明，ask 有告知全文與按鈕。 */
export type BackfillView = 'hidden' | 'not_submitter' | 'viewer' | 'ask';

/**
 * 已送出的申請（待業者接受、已接受），申請上沒有告知版本時，才有補同意。
 * 按鈕只在 recorded 是 false 而且 is_submitter 是 true 時顯示（資料段的 principal_notice）。
 */
export function backfillView(request: Pick<OwnerMandateRequest, 'status' | 'principal_notice'>, canConsent: boolean): BackfillView {
  if (request.status !== 'pending_practice' && request.status !== 'accepted') return 'hidden';
  const { recorded, is_submitter } = request.principal_notice;
  if (recorded || is_submitter === null) return 'hidden';
  if (!is_submitter) return 'not_submitter';
  return canConsent ? 'ask' : 'viewer';
}

/** 補同意時按了「不同意」：申請維持原狀，業者讀不到委託人，不能擬約。屋主能改成同意，或結束與收回申請。 */
export function backfillObjectedText(status: OwnerMandateRequest['status']): string {
  return status === 'accepted'
    ? '業者看不到你的資料，所以不能擬定契約。你能改按「同意」，也能結束申請。'
    : '業者接受後也看不到你的資料，所以不能擬定契約。你能改按「同意」，也能收回申請。';
}

/** 表態失敗時的文字。403 not_submitter 與其他伺服端訊息照原文，沒有訊息時用預設。 */
export function noticeFailureText(serverMessage: string | undefined): string {
  return serverMessage ? `${serverMessage}。` : '表態失敗。請稍後再按一次。';
}
