import { describe, expect, it } from 'vitest';
import { AUTH_CONFIG } from './config';
import { countOtpFailure, decideOtpIssue, decideOtpLength, isOtpLength, isOtpLive, type OtpRecord } from './otp-rules';

const NOW = new Date('2026-11-09T10:00:00Z');
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const later = (ms: number) => new Date(NOW.getTime() + ms);

const fresh: OtpRecord = { attempts: 0, createdAt: ago(1000), expiresAt: later(599_000), consumedAt: null };

describe('decideOtpIssue（同一 email 每分鐘 1 次）', () => {
  it('沒有紀錄時允許', () => {
    expect(decideOtpIssue(null, NOW)).toEqual({ allowed: true });
  });
  it('59 秒前寄過就擋下，並回傳還要等幾秒', () => {
    expect(decideOtpIssue(ago(59_000), NOW)).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(decideOtpIssue(ago(1_000), NOW)).toEqual({ allowed: false, retryAfterSec: 59 });
  });
  it('剛好 60 秒後允許', () => {
    expect(decideOtpIssue(ago(60_000), NOW)).toEqual({ allowed: true });
  });
  it('間隔取自設定值', () => {
    const cfg = { ...AUTH_CONFIG, otpResendIntervalMs: 5_000 };
    expect(decideOtpIssue(ago(4_000), NOW, cfg)).toEqual({ allowed: false, retryAfterSec: 1 });
    expect(decideOtpIssue(ago(5_000), NOW, cfg)).toEqual({ allowed: true });
  });
});

describe('isOtpLive（這一組還能不能用來登入）', () => {
  it('剛寄出、錯 4 次都還有效；錯滿 5 次就失效', () => {
    expect(isOtpLive(fresh, NOW)).toBe(true);
    expect(isOtpLive({ ...fresh, attempts: 4 }, NOW)).toBe(true);
    expect(isOtpLive({ ...fresh, attempts: 5 }, NOW)).toBe(false);
  });
  it('剛好到期的瞬間就失效；到期前一毫秒仍有效', () => {
    expect(isOtpLive({ ...fresh, expiresAt: NOW }, NOW)).toBe(false);
    expect(isOtpLive({ ...fresh, expiresAt: later(1) }, NOW)).toBe(true);
  });
  it('用過或作廢的不能再用', () => {
    expect(isOtpLive({ ...fresh, consumedAt: ago(10) }, NOW)).toBe(false);
  });
  it('錯誤次數上限取自設定值', () => {
    expect(isOtpLive({ ...fresh, attempts: 2 }, NOW, { ...AUTH_CONFIG, otpMaxAttempts: 2 })).toBe(false);
  });
});

describe('countOtpFailure（猜錯一次）', () => {
  it('次數加 1，第 5 次作廢', () => {
    expect(countOtpFailure(0)).toEqual({ attempts: 1, invalidate: false });
    expect(countOtpFailure(3)).toEqual({ attempts: 4, invalidate: false });
    expect(countOtpFailure(4)).toEqual({ attempts: 5, invalidate: true });
  });
});

describe('decideOtpLength（累計猜錯只讓碼變長）', () => {
  it('累計 9 次以內 6 碼，10 次起 8 碼', () => {
    expect(decideOtpLength(0)).toBe(6);
    expect(decideOtpLength(9)).toBe(6);
    expect(decideOtpLength(10)).toBe(8);
    expect(decideOtpLength(5_000)).toBe(8);
  });
  it('只有系統會寄出的位數算一次嘗試', () => {
    expect([5, 6, 7, 8, 9].filter((n) => isOtpLength(n))).toEqual([6, 8]);
  });
});
