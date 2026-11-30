import type { Answer, AnswerResult, PageLoad } from './api';
import type { ScreenState } from './ProxyConfirmScreen';

// 代辦申請確認頁的狀態轉移（MIL-258 畫面段乙）。純函式，不碰網路與畫面，測試直接呼叫。
// 規則：
// - 屋主先勾選獨立的同意句，才能按「確認」。取消勾選後，「確認」又不能按。
// - 「否認」不需要勾選，但要在頁面內的第二步再確認一次。
// - 送出中不能返回，也不能改勾選。
// - 409（告知或確認文字的版本過期）：頁面重新讀一次資料，勾選清空，並顯示提示請對方再讀。
// - 422 與 503：連結仍然有效，留在原畫面，對方能再按一次。
// - 送出成功後，連結已用掉。重新整理會看到無效連結的畫面，這是預期的行為。

export type ConfirmAction =
  | { type: 'loaded'; load: PageLoad }
  | { type: 'consent'; checked: boolean }
  | { type: 'startDecline' }
  | { type: 'back' }
  | { type: 'submitting'; answer: Answer }
  | { type: 'answered'; result: AnswerResult }
  /** 409 之後重新讀的結果。 */
  | { type: 'reloaded'; load: PageLoad };

export const initialState: ScreenState = { phase: 'loading' };

function fromLoad(load: PageLoad, updated: boolean): ScreenState {
  if (load.kind === 'ready') {
    return { phase: 'ready', view: load.view, consented: false, step: 'choose', submitting: false, error: null, updated };
  }
  if (load.kind === 'invalid') return { phase: 'invalid', message: load.message };
  return { phase: 'failed' };
}

export function confirmReducer(state: ScreenState, action: ConfirmAction): ScreenState {
  if (action.type === 'loaded') return fromLoad(action.load, false);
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
  }
}
