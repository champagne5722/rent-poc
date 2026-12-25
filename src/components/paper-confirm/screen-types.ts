import type { Answer, ConfirmationView } from './api';

// 紙本簽署確認頁的畫面狀態與操作的型別（MIL-250 畫面段乙）。只有型別，不含元件與樣式：
// 現行的畫面（ConfirmScreen，Ant Design）與官方元件的畫面（OfficialConfirmScreen，#1537）都吃這一份，狀態轉移用 state.ts 的 confirmReducer。

export type AnswerError = { kind: 'stale' | 'retry'; message: string };

/** 對方按了其中一個按鈕之後的「再確認一次」步驟。 */
export interface Review {
  answer: Answer;
  reason: string;
  submitting: boolean;
  error: AnswerError | null;
}

export type ScreenState =
  | { phase: 'loading' }
  | { phase: 'invalid'; message: string }
  | { phase: 'failed' }
  | { phase: 'ready'; view: ConfirmationView; acknowledged: boolean; review: Review | null }
  | { phase: 'done'; outcome: Answer };

export interface ScreenHandlers {
  onAcknowledge: (checked: boolean) => void;
  onStart: (answer: Answer) => void;
  onReason: (reason: string) => void;
  onBack: () => void;
  onSubmit: () => void;
  onReload: () => void;
}
