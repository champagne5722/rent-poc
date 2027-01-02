// 登入畫面的規則（#1520）：純函式，不碰畫面。登入頁與第一次登入的表單用同一份。
// API 的網址、欄位與回應格式不在這裡改（/api/auth/otp、/api/auth/verify）。

import { AUTH_CONFIG } from '@/lib/auth/config';
import { isOtpLength } from '@/lib/auth/otp-rules';

export interface ApiBody {
  error?: string;
  retryAfterSec?: number;
  /** 429 時：一分鐘內已寄出那一組的位數。 */
  codeLength?: number;
  field?: string;
  code?: string;
  data?: { redirectTo?: string; codeLength?: number };
}

export interface ApiResult {
  ok: boolean;
  status: number;
  body: ApiBody;
}

export async function postJson(url: string, body: unknown): Promise<ApiResult> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = (await response.json().catch(() => ({}))) as ApiBody;
  return { ok: response.ok, status: response.status, body: json ?? {} };
}

/** email 欄位的錯誤；沒有錯誤是 null。伺服器仍會再檢查一次。 */
export function emailError(value: string): string | null {
  const email = value.trim();
  if (email === '') return '請輸入 email';
  if (!/^\S+@\S+\.\S+$/.test(email)) return '請輸入正確的 email';
  return null;
}

/**
 * 驗證碼欄位的錯誤：位數不足。length 是最近寄出那一組的位數。
 * 先前寄出、還沒到期的碼也能用，它可能比較短，所以系統會寄出的位數都收。
 */
export function codeError(code: string, length: number): string | null {
  return code.length === length || (code.length < length && isOtpLength(code.length)) ? null : `請輸入 ${length} 碼驗證碼`;
}

/** codeLength：要輸入幾碼。伺服器沒帶時（前一版伺服器）是平常的位數。 */
export type SendCodeOutcome =
  | { kind: 'sent'; codeLength: number }
  | { kind: 'error'; message: string; retryAfterSec?: number; codeLength?: number };

/**
 * 寄驗證碼的結果。429 時帶伺服器回的秒數，畫面依它倒數。
 * 429 代表一分鐘內已經寄過一組到這個 email，那一組仍然有效，所以同時帶位數，讓畫面能直接輸入。
 */
export function sendCodeOutcome(result: ApiResult): SendCodeOutcome {
  if (result.ok) return { kind: 'sent', codeLength: result.body.data?.codeLength ?? AUTH_CONFIG.otpLength };
  const message = typeof result.body.error === 'string' ? result.body.error : '驗證碼寄送失敗，請稍後再試';
  if (result.status === 429 && typeof result.body.retryAfterSec === 'number') {
    return { kind: 'error', message, retryAfterSec: result.body.retryAfterSec, codeLength: result.body.codeLength ?? AUTH_CONFIG.otpLength };
  }
  return { kind: 'error', message };
}

export type VerifyOutcome = { kind: 'redirect'; to: string } | { kind: 'error'; message: string };

/**
 * 核對驗證碼的結果。網址有明確的 next（已經過 safeNextPath）時回到那裡；否則依伺服器回的落點。
 * 沒有身分的帳號，伺服器回的落點是建組織的畫面。
 */
export function verifyOutcome(result: ApiResult, next: string): VerifyOutcome {
  if (result.ok) {
    const redirectTo = result.body.data?.redirectTo;
    return { kind: 'redirect', to: next !== '/' ? next : typeof redirectTo === 'string' ? redirectTo : '/' };
  }
  return { kind: 'error', message: typeof result.body.error === 'string' ? result.body.error : '登入失敗，請重新輸入' };
}

/**
 * 同一時間只執行一次。填滿自動送出與 Enter 可能在同一個 tick 內連發，state 還沒更新，所以用閉包裡的旗標，不用 React state。
 * 回傳 true 表示這次有執行，false 表示進行中而略過。
 */
export function createSingleFlight(): (run: () => Promise<void>) => Promise<boolean> {
  let busy = false;
  return async (run) => {
    if (busy) return false;
    busy = true;
    try {
      await run();
      return true;
    } finally {
      busy = false;
    }
  };
}
