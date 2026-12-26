import type { MandatorContact, MandatorContactKey } from '@/lib/mandator-contact-rules';
import type { ProxyConfirmView, ProxyContactView } from './api';

// 代辦申請確認頁的畫面狀態與操作的型別（MIL-258 畫面段乙，#1537）。只有型別與空值，不含元件與樣式：
// 畫面（ProxyConfirmScreen）、欄位（ProxyContactFields）與狀態轉移（state.ts）都從這裡取，彼此不互相匯入。

export type ContactErrors = Partial<Record<MandatorContactKey, string>>;

export const emptyContact = (): MandatorContact => ({ registeredAddress: '', mailingAddress: '', phone: '' });

export type AnswerError = { message: string };

export type ScreenState =
  | { phase: 'loading' }
  | { phase: 'invalid'; message: string }
  | { phase: 'failed' }
  | {
      phase: 'ready';
      view: ProxyConfirmView;
      /** 獨立的同意句是否已勾選。 */
      consented: boolean;
      /** choose：看內容並選擇。decline：否認的第二步。 */
      step: 'choose' | 'decline';
      submitting: boolean;
      /** 422、503、網路錯誤等。連結仍然有效，對方能再按一次。 */
      error: AnswerError | null;
      /** 409 之後重新讀取過。顯示提示，請對方從頭再讀一次。 */
      updated: boolean;
      /** 屋主填的三項（MIL-265）。只有委託管理申請會顯示與送出。 */
      contact: MandatorContact;
      contactErrors: ContactErrors;
    }
  | {
      /** 補填頁：屋主已確認過，業者請屋主補填三項（MIL-265）。 */
      phase: 'contact';
      view: ProxyContactView;
      contact: MandatorContact;
      contactErrors: ContactErrors;
      /** 獨立的同意句是否已勾選。補填時屋主要先讀新增的告知，勾選後才能送出。 */
      consented: boolean;
      submitting: boolean;
      error: AnswerError | null;
      /** 409 之後重新讀取過。顯示提示，請對方從頭再讀一次。 */
      updated: boolean;
    }
  | { phase: 'done'; outcome: 'confirmed' | 'declined' | 'filled' };

export interface ScreenHandlers {
  onConsent: (checked: boolean) => void;
  onConfirm: () => void;
  onStartDecline: () => void;
  onSubmitDecline: () => void;
  onBack: () => void;
  onReload: () => void;
  onContactChange: (key: MandatorContactKey, value: string) => void;
  onContactBlur: (key: MandatorContactKey) => void;
  onSubmitContact: () => void;
}

export type ReadyState = Extract<ScreenState, { phase: 'ready' }>;
export type ContactState = Extract<ScreenState, { phase: 'contact' }>;
