import { MANDATOR_CONTACT_KEYS, mandatorContactFieldIssue, type MandatorContact, type MandatorContactKey } from '@/lib/mandator-contact-rules';
import type { Answer, AnswerResult, ContactResult, PageLoad } from './api';
import { emptyContact, type ContactErrors } from './ProxyContactFields';
import type { ScreenState } from './ProxyConfirmScreen';

// 代辦申請確認頁的狀態轉移（MIL-258 畫面段乙）。純函式，不碰網路與畫面，測試直接呼叫。
// 規則：
// - 屋主先勾選獨立的同意句，才能按「確認」。取消勾選後，「確認」又不能按。
// - 「否認」不需要勾選，但要在頁面內的第二步再確認一次。
// - 送出中不能返回，也不能改勾選。
// - 409（告知或確認文字的版本過期）：頁面重新讀一次資料，勾選清空，並顯示提示請對方再讀。
// - 422 與 503：連結仍然有效，留在原畫面，對方能再按一次。
// - 送出成功後，連結已用掉。重新整理會看到無效連結的畫面，這是預期的行為。
// - 委託管理申請（MIL-265）：屋主還要填戶籍地址、通訊地址與聯絡電話。按「確認」時先檢查三項，不合格就不送出，錯誤顯示在欄位下。
//   補填頁（業者請屋主補填）只有這三項，沒有確認與否認。

export type ConfirmAction =
  | { type: 'loaded'; load: PageLoad }
  | { type: 'consent'; checked: boolean }
  | { type: 'startDecline' }
  | { type: 'back' }
  | { type: 'submitting'; answer: Answer }
  | { type: 'answered'; result: AnswerResult }
  /** 409 之後重新讀的結果。 */
  | { type: 'reloaded'; load: PageLoad }
  | { type: 'contact'; key: MandatorContactKey; value: string }
  /** 離開欄位時檢查這一欄（前端指引 F8）。 */
  | { type: 'contactBlur'; key: MandatorContactKey }
  /** 按「確認」或「送出」時三項不合格。畫面顯示錯誤，不送出。 */
  | { type: 'contactInvalid'; errors: ContactErrors }
  | { type: 'submittingContact' }
  | { type: 'answeredContact'; result: ContactResult };

/** 檢查屋主填的三項。規則與委託人本人登入填寫相同。通過回空物件。 */
export function contactIssues(contact: MandatorContact): ContactErrors {
  const errors: ContactErrors = {};
  for (const key of MANDATOR_CONTACT_KEYS) {
    const issue = mandatorContactFieldIssue(key, contact[key]);
    if (issue) errors[key] = issue;
  }
  return errors;
}

/** 送出時的三項：前後空白去掉。 */
export function trimmedContact(contact: MandatorContact): MandatorContact {
  return { registeredAddress: contact.registeredAddress.trim(), mailingAddress: contact.mailingAddress.trim(), phone: contact.phone.trim() };
}

export const initialState: ScreenState = { phase: 'loading' };

function fromLoad(load: PageLoad, updated: boolean): ScreenState {
  if (load.kind === 'ready') {
    return {
      phase: 'ready',
      view: load.view,
      consented: false,
      step: 'choose',
      submitting: false,
      error: null,
      updated,
      contact: emptyContact(),
      contactErrors: {},
    };
  }
  if (load.kind === 'contact') {
    return { phase: 'contact', view: load.view, contact: emptyContact(), contactErrors: {}, consented: false, submitting: false, error: null, updated };
  }
  if (load.kind === 'invalid') return { phase: 'invalid', message: load.message };
  return { phase: 'failed' };
}

export function confirmReducer(state: ScreenState, action: ConfirmAction): ScreenState {
  if (action.type === 'loaded') return fromLoad(action.load, false);
  if (state.phase === 'contact') return contactReducer(state, action);
  if (state.phase !== 'ready') return state;

  switch (action.type) {
    case 'consent':
      if (state.submitting || state.step !== 'choose') return state;
      return { ...state, consented: action.checked };
    case 'startDecline':
      if (state.submitting || state.step !== 'choose') return state;
      return { ...state, step: 'decline', error: null };
    case 'back':
      if (state.submitting || state.step !== 'decline') return state;
      return { ...state, step: 'choose', error: null };
    case 'submitting':
      if (state.submitting) return state;
      if (action.answer === 'confirmed' && (!state.consented || state.step !== 'choose')) return state;
      if (action.answer === 'declined' && state.step !== 'decline') return state;
      return { ...state, submitting: true, error: null, updated: false };
    case 'answered': {
      if (!state.submitting) return state;
      const { result } = action;
      if (result.kind === 'done') return { phase: 'done', outcome: result.outcome };
      if (result.kind === 'invalid') return { phase: 'invalid', message: result.message };
      // 409：留在送出中，等重新讀取的結果（reloaded）。
      if (result.kind === 'stale') return state;
      return { ...state, submitting: false, error: { message: result.message } };
    }
    case 'reloaded':
      if (!state.submitting) return state;
      return fromLoad(action.load, true);
    case 'contact':
      if (state.submitting || state.step !== 'choose') return state;
      return { ...state, contact: { ...state.contact, [action.key]: action.value }, contactErrors: { ...state.contactErrors, [action.key]: undefined } };
    case 'contactInvalid':
      if (state.submitting) return state;
      return { ...state, contactErrors: action.errors };
    case 'contactBlur':
      if (state.submitting || state.step !== 'choose') return state;
      return { ...state, contactErrors: { ...state.contactErrors, [action.key]: mandatorContactFieldIssue(action.key, state.contact[action.key]) ?? undefined } };
    default:
      return state;
  }
}

function contactReducer(state: Extract<ScreenState, { phase: 'contact' }>, action: ConfirmAction): ScreenState {
  switch (action.type) {
    case 'consent':
      if (state.submitting) return state;
      return { ...state, consented: action.checked };
    case 'contact':
      if (state.submitting) return state;
      return { ...state, contact: { ...state.contact, [action.key]: action.value }, contactErrors: { ...state.contactErrors, [action.key]: undefined } };
    case 'contactInvalid':
      if (state.submitting) return state;
      return { ...state, contactErrors: action.errors };
    case 'contactBlur':
      if (state.submitting) return state;
      return { ...state, contactErrors: { ...state.contactErrors, [action.key]: mandatorContactFieldIssue(action.key, state.contact[action.key]) ?? undefined } };
    case 'submittingContact':
      if (state.submitting || !state.consented) return state;
      return { ...state, submitting: true, error: null, updated: false };
    case 'answeredContact': {
      if (!state.submitting) return state;
      const { result } = action;
      if (result.kind === 'done') return { phase: 'done', outcome: 'filled' };
      if (result.kind === 'invalid') return { phase: 'invalid', message: result.message };
      // 409：留在送出中，等重新讀取的結果（reloaded）
      if (result.kind === 'stale') return state;
      return { ...state, submitting: false, error: { message: result.message } };
    }
    case 'reloaded':
      if (!state.submitting) return state;
      return fromLoad(action.load, true);
    default:
      return state;
  }
}
