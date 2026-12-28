import { AUTH_CONFIG, type AuthConfig } from './config';

// 驗證碼的規則（純函式，時間由參數傳入，ADR-0022 決議 1）。
// 不碰資料庫與雜湊：呼叫端先查好次數、比對好雜湊，把事實交進來。
//
// 兩條原則：
// 1. 猜錯的次數跨驗證碼累計，分三個桶：同一帳號加同一來源、同一帳號、同一來源。重新要一組碼不會歸零。
// 2. 別人替同一個 email 要碼，不影響本人：寄送間隔看「同一帳號加同一來源」，新的一組不作廢舊的。

export interface OtpRecord {
  expiresAt: Date;
  /** 已使用或已作廢的時間，沒有則為 null。 */
  consumedAt: Date | null;
}

/** 這一組驗證碼現在還能不能用：沒用過、沒作廢、還沒到期。 */
export function isOtpUsable(record: OtpRecord, now: Date): boolean {
  return record.consumedAt === null && now.getTime() < record.expiresAt.getTime();
}

export interface OtpIssueFacts {
  /** 同一個 email、同一個來源最近一次寄出的時間。 */
  lastIssuedToAccountFromSource: Date | null;
  /** 累計期間內，同一個來源（不分 email）寄出的時間，舊的在前。 */
  issuedFromSource: readonly Date[];
}

export type OtpIssueDecision = { allowed: true } | { allowed: false; retryAfterSec: number };

const secondsUntil = (at: number, now: Date): number => Math.max(1, Math.ceil((at - now.getTime()) / 1000));

/**
 * 能不能寄出新的一組。
 * - 同一個 email 加同一個來源每分鐘 1 次。別的來源替同一個 email 要碼，不佔本人的間隔。
 * - 同一個來源在累計期間內的總數有上限，不分 email。
 */
export function decideOtpIssue(facts: OtpIssueFacts, now: Date, config: AuthConfig = AUTH_CONFIG): OtpIssueDecision {
  const last = facts.lastIssuedToAccountFromSource;
  if (last) {
    const readyAt = last.getTime() + config.otpResendIntervalMs;
    if (now.getTime() < readyAt) return { allowed: false, retryAfterSec: secondsUntil(readyAt, now) };
  }
  const windowStart = now.getTime() - config.otpWindowMs;
  const recent = facts.issuedFromSource.filter((at) => at.getTime() > windowStart);
  if (recent.length >= config.otpMaxIssuesPerSource) {
    // 最舊的那一次離開累計期間之後才有名額
    return { allowed: false, retryAfterSec: secondsUntil(recent[0].getTime() + config.otpWindowMs, now) };
  }
  return { allowed: true };
}

/** 累計期間內猜錯的次數。 */
export interface OtpFailureCounts {
  /** 同一個 email、同一個來源。 */
  accountAndSource: number;
  /** 同一個 email，所有來源。 */
  account: number;
  /** 同一個來源，所有 email。 */
  source: number;
}

export type OtpGuessDecision = { allowed: true } | { allowed: false; reason: 'account_source_limit' | 'account_limit' | 'source_limit' };

/**
 * 這一次輸入要不要比對。任何一個桶滿了就不比對，輸入正確也拒絕。
 * 帳號的總上限必須大於「帳號加來源」的上限：單一來源猜滿自己的桶就停，碰不到帳號的總上限，鎖不住從別的來源登入的本人。
 */
export function decideOtpGuess(counts: OtpFailureCounts, config: AuthConfig = AUTH_CONFIG): OtpGuessDecision {
  if (counts.accountAndSource >= config.otpMaxFailuresPerAccountSource) return { allowed: false, reason: 'account_source_limit' };
  if (counts.source >= config.otpMaxFailuresPerSource) return { allowed: false, reason: 'source_limit' };
  if (counts.account >= config.otpMaxFailuresPerAccount) return { allowed: false, reason: 'account_limit' };
  return { allowed: true };
}
