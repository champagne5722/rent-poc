// 更正 Email 的兩步（#1051）：先輸入新的 Email，再看舊的與新的、確認後才送出。
// 專案沒有 DOM 測試環境，所以步驟寫成純函式的狀態轉換。重點：
// - 第一步連按「更正」不會跳過確認：送出只在確認這一步，而且送出中不能再送。
// - 改了 Email 就清掉舊的錯誤（aria-invalid 跟著錯誤狀態）。

export interface CorrectEmailState {
  step: 'edit' | 'confirm';
  email: string;
  error: string | null;
  busy: boolean;
}

export type CorrectEmailAction = { type: 'type'; email: string } | { type: 'next' } | { type: 'back' } | { type: 'submit' } | { type: 'fail'; message: string };

export const INITIAL_CORRECT_EMAIL: CorrectEmailState = { step: 'edit', email: '', error: null, busy: false };

/** 現在能不能送出：只在確認這一步，而且不在送出中。 */
export const canSendCorrection = (s: CorrectEmailState): boolean => s.step === 'confirm' && !s.busy;

export function correctEmailReducer(s: CorrectEmailState, action: CorrectEmailAction): CorrectEmailState {
  switch (action.type) {
    case 'type':
      return s.busy ? s : { ...s, email: action.email, error: null };
    case 'next':
      return s.step === 'edit' && s.email.trim() !== '' ? { ...s, step: 'confirm', error: null } : s;
    case 'back':
      return s.step === 'confirm' && !s.busy ? { ...s, step: 'edit' } : s;
    case 'submit':
      return canSendCorrection(s) ? { ...s, busy: true, error: null } : s;
    case 'fail':
      return { ...s, busy: false, error: action.message };
  }
}
