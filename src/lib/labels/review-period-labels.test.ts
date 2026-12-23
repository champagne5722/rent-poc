// @vitest-environment node
import { describe, expect, it } from 'vitest';
import {
  MANDATOR_CONTACT_REVIEW_NOTE,
  REVIEW_DELIVERY_ERRORS,
  REVIEW_DELIVERY_TEXT,
  deliveryDateInputIssue,
  earliestSendText,
  formatFullDate,
  formatMonthDay,
  formatRecordedAt,
  reviewBlockText,
  reviewCodeOfReasons,
  reviewDeliveryErrorText,
  reviewDeliveryState,
  reviewSendErrorText,
  reviewSendFailureText,
  withoutReviewReasons,
} from './review-period-labels';
import { reviewDeliveryBeforeChangeMessage } from '../review-period';

// 審閱期的畫面文字與狀態（MIL-242 畫面段）。時間用假時鐘，邊界是台北時間 0 點。
// 交付日 2026-11-26，可簽日 2026-11-30（交付日加 4 日）。

const DELIVERED = '2026-11-26';
const at = (iso: string) => new Date(iso);

describe('審閱期狀態', () => {
  it('沒有交付日：租賃、轉租、委託管理都不能送簽，原因是先記錄交付日', () => {
    for (const contractType of ['lease', 'sublease', 'management'] as const) {
      const state = reviewDeliveryState({ contractType, deliveredOn: null, now: at('2026-11-30T00:00:00+08:00') });
      expect(state).toMatchObject({ required: true, status: 'unrecorded', canSend: false, signableOn: null });
      expect(state.blockReason).toBe('請先記錄交付契約全文的日期。');
    }
  });

  it('已記錄未滿：可簽日 11 月 30 日，原因寫最早日期', () => {
    const state = reviewDeliveryState({ contractType: 'lease', deliveredOn: DELIVERED, now: at('2026-11-29T23:59:59+08:00') });
    expect(state).toMatchObject({ status: 'waiting', canSend: false, signableOn: '2026-11-30' });
    expect(state.blockReason).toBe('審閱期還沒滿，最早 11 月 30 日能送簽。');
  });

  it('可簽日的 0 點起已滿，能送簽，仍顯示可簽日', () => {
    const state = reviewDeliveryState({ contractType: 'lease', deliveredOn: DELIVERED, now: at('2026-11-30T00:00:00+08:00') });
    expect(state).toMatchObject({ status: 'ready', canSend: true, signableOn: '2026-11-30', blockReason: null });
  });

  it('交付日當天與第 3 日都還沒滿', () => {
    for (const day of ['2026-11-26T12:00:00+08:00', '2026-11-29T12:00:00+08:00']) {
      expect(reviewDeliveryState({ contractType: 'sublease', deliveredOn: DELIVERED, now: at(day) }).canSend).toBe(false);
    }
  });

  it('包租不擋，沒有交付日也能送簽，也沒有可簽日', () => {
    const none = reviewDeliveryState({ contractType: 'master_lease', deliveredOn: null, now: at('2026-11-27T00:00:00+08:00') });
    expect(none).toMatchObject({ required: false, status: 'unrecorded', canSend: true, blockReason: null, signableOn: null });
    const filled = reviewDeliveryState({ contractType: 'master_lease', deliveredOn: DELIVERED, now: at('2026-11-27T00:00:00+08:00') });
    expect(filled).toMatchObject({ required: false, status: 'ready', canSend: true, signableOn: null });
  });
});

describe('原因與錯誤碼的固定文字', () => {
  it('兩個碼都認得', () => {
    expect(reviewSendErrorText('review_not_delivered')).toBe('請先記錄交付契約全文的日期。');
    expect(reviewSendErrorText('review_period_open', '2026-12-01')).toBe('審閱期還沒滿，最早 12 月 1 日能送簽。');
  });

  it('409 沒帶 signable_on 時不編日期', () => {
    expect(reviewSendErrorText('review_period_open', null)).toBe('審閱期還沒滿，請等到可簽日再送簽。');
  });

  it('其他碼回 null，由呼叫端用原本的文字', () => {
    expect(reviewSendErrorText('mandator_contact_required')).toBeNull();
    expect(reviewSendErrorText(undefined)).toBeNull();
  });

  it('送簽失敗回應：409 帶 signable_on 顯示日期', () => {
    expect(reviewSendFailureText({ code: 'review_period_open', signable_on: '2026-12-01', error: '原文' }, null)).toBe('審閱期還沒滿，最早 12 月 1 日能送簽。');
    expect(reviewSendFailureText({ code: 'review_not_delivered' }, null)).toBe('請先記錄交付契約全文的日期。');
  });

  it('送簽失敗回應：400 的 reasons 帶碼，日期用畫面已知的可簽日', () => {
    const json = { error: '送簽前檢查未通過', reasons: [{ code: 'duplicate_email' }, { code: 'review_period_open' }] };
    expect(reviewSendFailureText(json, '2026-11-30')).toBe('審閱期還沒滿，最早 11 月 30 日能送簽。');
    expect(reviewSendFailureText({ reasons: [{ code: 'review_not_delivered' }] }, null)).toBe('請先記錄交付契約全文的日期。');
  });

  it('送簽失敗回應：沒有審閱期的碼回 null', () => {
    expect(reviewSendFailureText({ error: '其他', reasons: [{ code: 'duplicate_email' }] }, null)).toBeNull();
    expect(reviewSendFailureText({ code: 'mandator_contact_required' }, null)).toBeNull();
    expect(reviewSendFailureText({}, null)).toBeNull();
  });

  it('預覽的原因清單：挑出審閱期的碼，並能去掉', () => {
    const reasons = [{ code: 'duplicate_email', message: 'a' }, { code: 'review_not_delivered', message: 'b' }];
    expect(reviewCodeOfReasons(reasons)).toBe('review_not_delivered');
    expect(withoutReviewReasons(reasons)).toEqual([{ code: 'duplicate_email', message: 'a' }]);
    expect(reviewCodeOfReasons([])).toBeNull();
    expect(reviewCodeOfReasons(null)).toBeNull();
  });

  it('記錄交付日失敗的固定文字，不顯示伺服器原文', () => {
    expect(reviewDeliveryErrorText(400, 'review_delivery_date_invalid')).toBe(REVIEW_DELIVERY_ERRORS.future);
    expect(reviewDeliveryErrorText(409, null)).toBe(REVIEW_DELIVERY_ERRORS.notDraft);
    expect(reviewDeliveryErrorText(500, null)).toBe(REVIEW_DELIVERY_ERRORS.failed);
    expect(reviewDeliveryErrorText(0, null)).toBe(REVIEW_DELIVERY_ERRORS.failed);
  });
});

describe('日期欄的輸入檢查', () => {
  it('空白、不存在的日期、未來的日期都回錯誤，今天與更早的日期通過', () => {
    expect(deliveryDateInputIssue('', '2026-11-30')).toBe(REVIEW_DELIVERY_ERRORS.empty);
    expect(deliveryDateInputIssue('2026-02-30', '2026-11-30')).toBe(REVIEW_DELIVERY_ERRORS.invalid);
    expect(deliveryDateInputIssue('2026-12-01', '2026-11-30')).toBe(REVIEW_DELIVERY_ERRORS.future);
    expect(deliveryDateInputIssue('2026-11-30', '2026-11-30')).toBeNull();
    expect(deliveryDateInputIssue('2026-01-05', '2026-11-30')).toBeNull();
  });

  it('內容改動過：早於最後改動日回原因與最早能填的日期，改動日當天與之後通過（#1312）', () => {
    expect(deliveryDateInputIssue('2026-11-29', '2026-11-30', '2026-11-30')).toBe(reviewDeliveryBeforeChangeMessage('2026-11-30'));
    expect(deliveryDateInputIssue('2026-11-30', '2026-11-30', '2026-11-30')).toBeNull();
    expect(deliveryDateInputIssue('2026-11-30', '2026-11-30', null)).toBeNull();
    expect(deliveryDateInputIssue('2026-01-05', '2026-11-30', null)).toBeNull();
  });
});

describe('日期與時間的格式', () => {
  it('月日、年月日、最早送簽日', () => {
    expect(formatMonthDay('2026-12-01')).toBe('12 月 1 日');
    expect(formatFullDate('2026-12-01')).toBe('2026 年 12 月 1 日');
    expect(earliestSendText('2026-12-01')).toBe('最早 12 月 1 日能送簽');
  });

  it('記錄時間用台北時間', () => {
    expect(formatRecordedAt('2026-11-29T10:30:00.000Z')).toBe('2026-11-29 18:30');
    expect(formatRecordedAt('2026-11-29T16:05:00.000Z')).toBe('2026-11-30 00:05');
    expect(formatRecordedAt(null)).toBe('');
    expect(formatRecordedAt('不是時間')).toBe('');
  });
});

describe('用詞', () => {
  it('不寫「滿 72 小時」，寫滿三日（交付日不算）；不提供略過的文字', () => {
    const all = JSON.stringify([REVIEW_DELIVERY_TEXT, REVIEW_DELIVERY_ERRORS, reviewBlockText('review_period_open', '2026-12-01'), MANDATOR_CONTACT_REVIEW_NOTE]);
    expect(all).not.toMatch(/72|略過|縮短|跳過|豁免|免除/);
    expect(REVIEW_DELIVERY_TEXT.gateRule).toContain('滿三日（交付日不算）');
    expect(REVIEW_DELIVERY_TEXT.help).toBe('依內政部的定型化契約應記載事項，契約要給對方至少三日的審閱期。請填你把契約全文交給對方的日期。契約上會印這個日期。');
    expect(REVIEW_DELIVERY_TEXT.cleared).toBe('內容已改動，請重新記錄交付日');
    expect(MANDATOR_CONTACT_REVIEW_NOTE).toBe('修改後，業者要重新記錄交付日。');
  });
});
