// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import { REVIEW_DELIVERY_ERRORS, REVIEW_DELIVERY_TEXT, reviewDeliveryState } from '@/lib/labels/review-period-labels';
import type { ContractType } from '@/lib/labels';
import { ReviewDeliveryBody, type ReviewDeliveryBodyProps } from './ReviewDeliverySection';

// 「交付契約全文的日期」區塊的畫面（MIL-242 畫面段）：沒有交付日、已記錄未滿、已滿、被清空、包租、錯誤。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。時間用假時鐘，交付日 2026-11-26，可簽日 2026-11-30。

const TODAY = '2026-11-29';
const RECORDED_AT = '2026-11-29T10:30:00.000Z';

function render(
  contractType: ContractType,
  deliveredOn: string | null,
  now: string,
  extra: Partial<ReviewDeliveryBodyProps> = {},
) {
  const props: ReviewDeliveryBodyProps = {
    state: reviewDeliveryState({ contractType, deliveredOn, now: new Date(now) }),
    deliveredAt: deliveredOn ? RECORDED_AT : null,
    cleared: false,
    value: deliveredOn ?? '',
    onValueChange: vi.fn(),
    onSubmit: vi.fn(),
    saving: false,
    error: null,
    statusId: 'review-status',
    today: TODAY,
    ...extra,
  };
  return renderToStaticMarkup(createElement(AntApp, null, createElement(ReviewDeliveryBody, props)));
}

describe('交付日區塊', () => {
  it('沒有交付日：標題、固定說明、空白日期欄、記錄按鈕，狀態說明送簽前要先記錄', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.title);
    expect(html).toContain('依內政部的定型化契約應記載事項，契約要給對方至少三日的審閱期。請填你把契約全文交給對方的日期。契約上會印這個日期。');
    expect(html).toContain('滿三日（交付日不算）');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.unrecorded);
    expect(html).toContain(REVIEW_DELIVERY_TEXT.record);
    expect(html).not.toContain(REVIEW_DELIVERY_TEXT.rerecord);
    // 預設空白，不替使用者填今天。日期欄上限是今天
    expect(html).toMatch(/<input[^>]*type="date"[^>]*value=""/);
    expect(html).toContain(`max="${TODAY}"`);
    expect(html).not.toContain(`value="${TODAY}"`);
    expect(html).toContain('id="review-status"');
    expect(html).toContain('role="status"');
  });

  it('日期欄有看得見的 label，並與欄位用 id 關聯', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00');
    const forId = /<label for="([^"]+)"[^>]*>交付日<\/label>/.exec(html)?.[1];
    expect(forId).toBeTruthy();
    expect(html).toContain(`id="${forId}"`);
    expect(html).toContain('name="delivered_on"');
  });

  it('已記錄未滿：顯示交付日、最早能送簽的日期、記錄時間（台北），按鈕變重新記錄', () => {
    const html = render('lease', '2026-11-26', '2026-11-29T12:00:00+08:00');
    expect(html).toContain('2026 年 11 月 26 日');
    expect(html).toContain('最早 11 月 30 日能送簽');
    expect(html).toContain('2026-11-29 18:30');
    expect(html).toContain('審閱期還沒滿，最早 11 月 30 日能送簽。');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.rerecord);
    expect(html).toMatch(/<input[^>]*value="2026-11-26"/);
  });

  it('已滿：狀態說明審閱期已滿', () => {
    const html = render('lease', '2026-11-26', '2026-11-30T00:00:00+08:00');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.ready);
    expect(html).toContain('最早 11 月 30 日能送簽');
    expect(html).not.toContain('審閱期還沒滿');
  });

  it('被清空：顯示「內容已改動，請重新記錄交付日」，沒有舊的交付日', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00', { cleared: true });
    expect(html).toContain(REVIEW_DELIVERY_TEXT.cleared);
    expect(html).not.toContain('最早');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.record);
    // 同一句不重複：被清空時不另外顯示「尚未記錄」
    expect(html).not.toContain(REVIEW_DELIVERY_TEXT.unrecorded);
  });

  it('包租：說明能選填，不顯示必填的說明與送簽阻擋', () => {
    const html = render('master_lease', null, '2026-11-29T12:00:00+08:00');
    expect(html).toContain(REVIEW_DELIVERY_TEXT.optionalNote);
    expect(html).toContain(REVIEW_DELIVERY_TEXT.unrecordedOptional);
    expect(html).not.toContain(REVIEW_DELIVERY_TEXT.gateRule);
    expect(html).not.toContain('才能送簽');
  });

  it('包租填了交付日：顯示交付日，不顯示可簽日', () => {
    const html = render('master_lease', '2026-11-26', '2026-11-27T12:00:00+08:00');
    expect(html).toContain('2026 年 11 月 26 日');
    expect(html).not.toContain('能送簽');
  });

  it('錯誤：用 role=alert，欄位 aria-invalid 並以 aria-describedby 連到錯誤文字', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00', { error: REVIEW_DELIVERY_ERRORS.future });
    expect(html).toContain(REVIEW_DELIVERY_ERRORS.future);
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-invalid="true"');
    const describedBy = /aria-describedby="([^"]+)"/.exec(html)?.[1];
    expect(describedBy).toBeTruthy();
    expect(html).toContain(`id="${describedBy}"`);
  });

  it('沒有錯誤時不帶 aria-invalid 與 aria-describedby', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00');
    expect(html).not.toContain('aria-invalid');
    expect(html).not.toContain('aria-describedby');
  });

  it('沒有略過或縮短審閱期的入口', () => {
    const html = render('lease', null, '2026-11-29T12:00:00+08:00');
    expect(html).not.toMatch(/略過|縮短|跳過|放棄審閱|72/);
    expect(html.match(/<button/g)).toHaveLength(1);
  });
});
