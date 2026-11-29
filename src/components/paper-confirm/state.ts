import type { Answer, AnswerResult, PageLoad } from './api';
import type { ScreenState } from './ConfirmScreen';

// 確認頁的狀態轉移（MIL-250 畫面段乙）。純函式，不碰網路與畫面，測試直接呼叫。
// 規則：
// - 對方先勾選「我已閱讀個人資料告知」，才能進入「再確認一次」。取消勾選時，不會停在再確認的步驟。
// - 送出中不能返回，也不能改原因。
// - 送出後，連結已用掉。重新整理會看到無效連結的畫面，這是預期的行為。

export type ConfirmAction =
  | { type: 'loaded'; load: PageLoad }
  | { type: 'acknowledge'; checked: boolean }
  | { type: 'start'; answer: Answer }
  | { type: 'reason'; reason: string }
  | { type: 'back' }
  | { type: 'submitting' }
  | { type: 'answered'; result: AnswerResult };

export const initialState: ScreenState = { phase: 'loading' };

export function confirmReducer(state: ScreenState, action: ConfirmAction): ScreenState {
  if (action.type === 'loaded') {
    const { load } = action;
    if (load.kind === 'ready') return { phase: 'ready', view: load.view, acknowledged: false, review: null };
    if (load.kind === 'invalid') return { phase: 'invalid', message: load.message };
    return { phase: 'failed' };
  }
  if (state.phase !== 'ready') return state;
  const { review } = state;

  switch (action.type) {
    case 'acknowledge':
      if (review?.submitting) return state;
      return { ...state, acknowledged: action.checked, review: action.checked ? review : null };
    case 'start':
      if (!state.acknowledged || review) return state;
      return { ...state, review: { answer: action.answer, reason: '', submitting: false, error: null } };
    case 'reason':
      if (!review || review.submitting) return state;
      return { ...state, review: { ...review, reason: action.reason } };
    case 'back':
      if (!review || review.submitting) return state;
      return { ...state, review: null };
    case 'submitting':
      if (!review || review.submitting) return state;
      return { ...state, review: { ...review, submitting: true, error: null } };
    case 'answered': {
      if (!review) return state;
      const { result } = action;
      if (result.kind === 'done') return { phase: 'done', outcome: result.outcome };
      if (result.kind === 'invalid') return { phase: 'invalid', message: result.message };
      return { ...state, review: { ...review, submitting: false, error: { kind: result.kind, message: result.message } } };
    }
  }
}
