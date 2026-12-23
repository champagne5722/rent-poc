import { describe, expect, it } from 'vitest';
import {
  REVIEW_NOT_DELIVERED_CODE,
  REVIEW_PERIOD_OPEN_CODE,
  isCalendarDate,
  reviewDeliveryBeforeChangeMessage,
  reviewDeliveryDateIssue,
  reviewGate,
  reviewGateApplies,
  reviewSignableFrom,
  reviewSignableOn,
  taipeiDateOf,
} from './review-period';

// 台北是 UTC+8。「台北 12-04 0 點」是 UTC 12-03 16:00。
const at = (taipei: string) => new Date(`${taipei}+08:00`);

describe('可簽日', () => {
  it.each([
    ['2026-11-29', '2026-12-03'],
    ['2026-11-26', '2026-11-30'],
    ['2026-12-28', '2027-01-01'],
    ['2028-02-26', '2028-03-01'],
    ['2027-02-25', '2027-03-01'],
  ])('交付日 %s 的可簽日是 %s（加 4 日，始日不算入）', (delivered, signable) => {
    expect(reviewSignableOn(delivered)).toBe(signable);
  });

  it('可簽的時點是可簽日 0 點（台北）', () => {
    expect(reviewSignableFrom('2026-11-29').toISOString()).toBe('2026-12-02T16:00:00.000Z');
  });

  it('交付日不是日曆日時擲出錯誤', () => {
    expect(() => reviewSignableOn('2026-02-30')).toThrow();
    expect(() => reviewSignableOn('2026/11/29')).toThrow();
  });
});

describe('審閱期閘門的邊界（交付日 2026-11-29）', () => {
  const gate = (now: Date, contractType: 'lease' | 'sublease' | 'management' = 'lease') =>
    reviewGate({ contractType, deliveredOn: '2026-11-29', now });

  it.each([
    ['交付日當天 0 點', '2026-11-29T00:00:00'],
    ['交付日當天 23:59', '2026-11-29T23:59:59'],
    ['第 1 日', '2026-11-30T12:00:00'],
    ['第 2 日', '2026-12-01T12:00:00'],
    ['第 3 日 23:59:59', '2026-12-02T23:59:59'],
  ])('%s 被擋下，回審閱期未滿的碼與可簽日', (_label, taipei) => {
    expect(gate(at(taipei))).toEqual({
      ok: false,
      code: REVIEW_PERIOD_OPEN_CODE,
      message: expect.stringContaining('2026-12-03'),
      signableOn: '2026-12-03',
    });
  });

  it('第 4 日 0 點放行', () => {
    expect(gate(at('2026-12-03T00:00:00'))).toEqual({ ok: true });
  });

  it('第 4 日 0 點前一毫秒仍被擋下', () => {
    expect(gate(new Date(at('2026-12-03T00:00:00').getTime() - 1)).ok).toBe(false);
  });

  it('第 5 日以後放行', () => {
    expect(gate(at('2026-12-10T08:00:00'))).toEqual({ ok: true });
  });

  it.each(['lease', 'sublease', 'management'] as const)('%s 受閘門管', (type) => {
    expect(reviewGateApplies(type)).toBe(true);
    expect(gate(at('2026-11-30T12:00:00'), type).ok).toBe(false);
  });

  it('沒有交付日時回另一個固定的碼', () => {
    expect(reviewGate({ contractType: 'lease', deliveredOn: null, now: at('2027-01-01T00:00:00') })).toEqual({
      ok: false,
      code: REVIEW_NOT_DELIVERED_CODE,
      message: expect.stringContaining('請先記錄交付契約全文的日期'),
      signableOn: null,
    });
    expect(reviewGate({ contractType: 'management', deliveredOn: undefined, now: new Date() }).ok).toBe(false);
  });

  it('包租不適用：沒有交付日也放行，有交付日但未滿也放行', () => {
    expect(reviewGateApplies('master_lease')).toBe(false);
    expect(reviewGate({ contractType: 'master_lease', deliveredOn: null, now: new Date() })).toEqual({ ok: true });
    expect(reviewGate({ contractType: 'master_lease', deliveredOn: '2026-11-29', now: at('2026-11-29T12:00:00') })).toEqual({ ok: true });
  });
});

describe('交付日的輸入檢查', () => {
  const now = at('2026-11-29T00:30:00');

  it('台北日期的今天可以', () => {
    expect(reviewDeliveryDateIssue('2026-11-29', now)).toBeNull();
  });

  it('過去的日期可以', () => {
    expect(reviewDeliveryDateIssue('2026-01-01', now)).toBeNull();
  });

  it('明天不行', () => {
    expect(reviewDeliveryDateIssue('2026-11-30', now)).toBe('交付日不得晚於今天');
  });

  it('日期以台北為準：UTC 還在前一天，台北已是今天', () => {
    // 2026-11-29 00:30 台北 = 2026-11-28 16:30 UTC
    expect(now.toISOString()).toBe('2026-11-28T16:30:00.000Z');
    expect(taipeiDateOf(now)).toBe('2026-11-29');
    expect(reviewDeliveryDateIssue('2026-11-29', now)).toBeNull();
  });

  it.each([null, undefined, 20261129, '2026-13-01', '2026-02-30', '26-11-29', '2026-11-29T00:00:00Z', ''])('格式不對 %s 不行', (value) => {
    expect(reviewDeliveryDateIssue(value, now)).toBe('交付日必須是 YYYY-MM-DD 的日期');
    expect(isCalendarDate(value)).toBe(false);
  });
});

describe('交付日不得早於契約內容最後改動日（#1312）', () => {
  const now = at('2026-12-23T10:00:00');

  it('沒有改動日（沒改過內容）：維持舊規則，建立日之前的日期可以', () => {
    expect(reviewDeliveryDateIssue('2026-10-23', now, null)).toBeNull();
    expect(reviewDeliveryDateIssue('2026-10-23', now, undefined)).toBeNull();
  });

  it('早於改動日不行，說明原因與最早能填的日期', () => {
    const issue = reviewDeliveryDateIssue('2026-12-21', now, '2026-12-22');
    expect(issue).toBe(reviewDeliveryBeforeChangeMessage('2026-12-22'));
    expect(issue).toContain('2026-12-22');
    expect(issue).toContain('最早能填');
  });

  it('改動日當天與之後可以', () => {
    expect(reviewDeliveryDateIssue('2026-12-22', now, '2026-12-22')).toBeNull();
    expect(reviewDeliveryDateIssue('2026-12-23', now, '2026-12-22')).toBeNull();
  });

  it('晚於今天仍先擋，格式不對仍先擋', () => {
    expect(reviewDeliveryDateIssue('2026-12-24', now, '2026-12-22')).toBe('交付日不得晚於今天');
    expect(reviewDeliveryDateIssue('2026-12-2', now, '2026-12-22')).toBe('交付日必須是 YYYY-MM-DD 的日期');
  });

  it('改動日以台北日期為準：UTC 還在前一天，台北已是今天', () => {
    // 2026-12-23 00:30 台北 = 2026-12-22 16:30 UTC。台北的今天是 12-23，改動日也是 12-23，12-22 不行
    const lateNight = at('2026-12-23T00:30:00');
    expect(reviewDeliveryDateIssue('2026-12-22', lateNight, taipeiDateOf(lateNight))).toBe(reviewDeliveryBeforeChangeMessage('2026-12-23'));
    expect(reviewDeliveryDateIssue('2026-12-23', lateNight, taipeiDateOf(lateNight))).toBeNull();
  });
});
