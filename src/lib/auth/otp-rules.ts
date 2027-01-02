import { AUTH_CONFIG, type AuthConfig } from './config';

// 驗證碼的規則（純函式，時間由參數傳入，ADR-0022 決議 1）。
// 不碰資料庫與雜湊：呼叫端先比對好雜湊，把「是否相符」交進來。

export interface OtpRecord {
  attempts: number;
  createdAt: Date;
  expiresAt: Date;
  /** 已使用或已作廢的時間，沒有則為 null。 */
  consumedAt: Date | null;
}

export type OtpIssueDecision = { allowed: true } | { allowed: false; retryAfterSec: number };

/** 同一 email 每分鐘 1 次：lastIssuedAt 是這個 email 最近一次寄出的時間。 */
export function decideOtpIssue(lastIssuedAt: Date | null, now: Date, config: AuthConfig = AUTH_CONFIG): OtpIssueDecision {
  if (!lastIssuedAt) return { allowed: true };
  const elapsed = now.getTime() - lastIssuedAt.getTime();
  if (elapsed >= config.otpResendIntervalMs) return { allowed: true };
  return { allowed: false, retryAfterSec: Math.ceil((config.otpResendIntervalMs - elapsed) / 1000) };
}

/**
 * 新的一組要用幾碼。failures 是這個 email 在 otpFailureWindowMs 內累計猜錯的次數，成功登入不扣掉。
 * 累計猜錯不拒絕任何人：本人照樣要得到碼、照樣能登入，只是碼變長，猜中的機會因此變小。
 */
export function decideOtpLength(failures: number, config: AuthConfig = AUTH_CONFIG): number {
  return failures >= config.otpLongAfterFailures ? config.otpLongLength : config.otpLength;
}

/** 系統會寄出的位數。輸入的位數不在這裡面，就不是一次嘗試。 */
export function isOtpLength(length: number, config: AuthConfig = AUTH_CONFIG): boolean {
  return length === config.otpLength || length === config.otpLongLength;
}

/** 還能用來登入：沒用過、沒作廢、沒過期、猜錯沒到上限。 */
export function isOtpLive(record: OtpRecord, now: Date, config: AuthConfig = AUTH_CONFIG): boolean {
  return !record.consumedAt && now.getTime() < record.expiresAt.getTime() && record.attempts < config.otpMaxAttempts;
}

/** 猜錯一次之後的次數，以及這一組是不是因此作廢。 */
export function countOtpFailure(attempts: number, config: AuthConfig = AUTH_CONFIG): { attempts: number; invalidate: boolean } {
  return { attempts: attempts + 1, invalidate: attempts + 1 >= config.otpMaxAttempts };
}
