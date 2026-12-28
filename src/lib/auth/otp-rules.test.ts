import { describe, expect, it } from 'vitest';
import { AUTH_CONFIG } from './config';
import { decideOtpGuess, decideOtpIssue, isOtpUsable, type OtpFailureCounts } from './otp-rules';

const NOW = new Date('2026-11-09T10:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const later = (ms: number) => new Date(NOW.getTime() + ms);
const MINUTE = 60_000;

describe('decideOtpIssue', () => {
  const none = { lastIssuedToAccountFromSource: null, issuedFromSource: [] };

  it('這個來源沒有寄過時允許', () => {
    expect(decideOtpIssue(none, NOW)).toEqual({ allowed: true });
  });
  it('同一個 email 加同一個來源，59 秒前寄過就擋下，並回傳還要等幾秒', () => {
    expect(decideOtpIssue({ ...none, lastIssuedToAccountFromSource: ago(59_000) }, NOW)).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(decideOtpIssue({ ...none, lastIssuedToAccountFromSource: ago(1_000) }, NOW)).toEqual({ allowed: false, retryAfterSec: 59 });
  });
  it('剛好 60 秒後允許', () => {
    expect(decideOtpIssue({ ...none, lastIssuedToAccountFromSource: ago(60_000) }, NOW)).toEqual({ allowed: true });
  });
  it('間隔取自設定值', () => {
    const cfg = { ...AUTH_CONFIG, otpResendIntervalMs: 5_000 };
    expect(decideOtpIssue({ ...none, lastIssuedToAccountFromSource: ago(4_000) }, NOW, cfg)).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(decideOtpIssue({ ...none, lastIssuedToAccountFromSource: ago(5_000) }, NOW, cfg)).toEqual({ allowed: true });
  });
  it('同一個來源在累計期間內寄到上限就擋下，等最舊的那一次離開期間', () => {
    const issued = Array.from({ length: AUTH_CONFIG.otpMaxIssuesPerSource }, (_, i) => ago((50 - i) * MINUTE));
    expect(decideOtpIssue({ lastIssuedToAccountFromSource: null, issuedFromSource: issued }, NOW)).toEqual({ allowed: false, retryAfterSec: 10 * 60 });
    expect(decideOtpIssue({ lastIssuedToAccountFromSource: null, issuedFromSource: issued.slice(1) }, NOW)).toEqual({ allowed: true });
  });
  it('累計期間以外的不算', () => {
    const old = Array.from({ length: AUTH_CONFIG.otpMaxIssuesPerSource }, () => ago(AUTH_CONFIG.otpWindowMs));
    expect(decideOtpIssue({ lastIssuedToAccountFromSource: null, issuedFromSource: old }, NOW)).toEqual({ allowed: true });
  });
});

describe('decideOtpGuess', () => {
  const zero: OtpFailureCounts = { accountAndSource: 0, account: 0, source: 0 };

  it('三個桶都沒滿時比對', () => {
    expect(decideOtpGuess(zero)).toEqual({ allowed: true });
    expect(
      decideOtpGuess({
        accountAndSource: AUTH_CONFIG.otpMaxFailuresPerAccountSource - 1,
        account: AUTH_CONFIG.otpMaxFailuresPerAccount - 1,
        source: AUTH_CONFIG.otpMaxFailuresPerSource - 1,
      }),
    ).toEqual({ allowed: true });
  });
  it('同一個 email 加同一個來源滿了', () => {
    expect(decideOtpGuess({ ...zero, accountAndSource: AUTH_CONFIG.otpMaxFailuresPerAccountSource })).toEqual({ allowed: false, reason: 'account_source_limit' });
  });
  it('同一個來源滿了', () => {
    expect(decideOtpGuess({ ...zero, source: AUTH_CONFIG.otpMaxFailuresPerSource })).toEqual({ allowed: false, reason: 'source_limit' });
  });
  it('同一個 email 所有來源合計滿了', () => {
    expect(decideOtpGuess({ ...zero, account: AUTH_CONFIG.otpMaxFailuresPerAccount })).toEqual({ allowed: false, reason: 'account_limit' });
  });
  it('上限取自設定值', () => {
    const cfg = { ...AUTH_CONFIG, otpMaxFailuresPerAccountSource: 2 };
    expect(decideOtpGuess({ ...zero, accountAndSource: 1 }, cfg)).toEqual({ allowed: true });
    expect(decideOtpGuess({ ...zero, accountAndSource: 2 }, cfg)).toMatchObject({ allowed: false });
  });
  it('設定值：帳號的總上限大於單一來源的上限，單一來源鎖不住從別的來源登入的本人', () => {
    expect(AUTH_CONFIG.otpMaxFailuresPerAccount).toBeGreaterThan(AUTH_CONFIG.otpMaxFailuresPerAccountSource);
    expect(AUTH_CONFIG.otpMaxFailuresPerSource).toBeGreaterThanOrEqual(AUTH_CONFIG.otpMaxFailuresPerAccountSource);
    // 清除舊紀錄的期限是一天，累計期間不得更長
    expect(AUTH_CONFIG.otpWindowMs).toBeLessThanOrEqual(24 * 60 * MINUTE);
  });
});

describe('isOtpUsable', () => {
  it('沒用過、還沒到期才能用；剛好到期的瞬間就失效', () => {
    expect(isOtpUsable({ expiresAt: later(1), consumedAt: null }, NOW)).toBe(true);
    expect(isOtpUsable({ expiresAt: NOW, consumedAt: null }, NOW)).toBe(false);
    expect(isOtpUsable({ expiresAt: later(1000), consumedAt: ago(10) }, NOW)).toBe(false);
  });
});
