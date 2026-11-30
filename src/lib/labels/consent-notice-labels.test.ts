import { describe, expect, it } from 'vitest';
import { NOTICE_STALE_CODE as SERVER_STALE_CODE } from '@/lib/consent';
import { NOTICE_STALE_CODE, NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from './consent-notice-labels';

describe('isNoticeStale', () => {
  it('409 加 notice_stale 才算過期', () => {
    expect(isNoticeStale(409, { error: '任何文字', code: 'notice_stale' })).toBe(true);
  });

  it('其他 409 不算過期', () => {
    expect(isNoticeStale(409, { error: 'x', code: 'principal_notice_required' })).toBe(false);
    expect(isNoticeStale(409, { error: 'x' })).toBe(false);
    expect(isNoticeStale(409, null)).toBe(false);
    expect(isNoticeStale(409, 'notice_stale')).toBe(false);
  });

  it('不是 409 時，即使 code 相同也不算過期', () => {
    expect(isNoticeStale(400, { code: 'notice_stale' })).toBe(false);
    expect(isNoticeStale(200, { code: 'notice_stale' })).toBe(false);
  });

  it('code 與伺服端相同', () => {
    expect(NOTICE_STALE_CODE).toBe(SERVER_STALE_CODE);
  });
});

describe('hasNoticeVersion', () => {
  it('整數才有版本', () => {
    expect(hasNoticeVersion(1)).toBe(true);
    expect(hasNoticeVersion(undefined)).toBe(false);
    expect(hasNoticeVersion(null)).toBe(false);
    expect(hasNoticeVersion('1')).toBe(false);
    expect(hasNoticeVersion(1.5)).toBe(false);
  });
});

describe('NOTICE_STALE_TEXT', () => {
  it('每句 40 字以內', () => {
    for (const sentence of NOTICE_STALE_TEXT.split('。').filter(Boolean)) expect(sentence.length).toBeLessThanOrEqual(40);
  });
});
