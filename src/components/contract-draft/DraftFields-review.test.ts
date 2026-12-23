// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import { initialDraftFields } from '@/lib/contract-draft/values';
import type { Contract } from '@/lib/types';
import DraftFormView from './DraftFields';

// 交付契約全文日期欄的畫面（#1164）：上限是今天、常駐顯示交付日／可簽日／記錄時間、被清空的提示、包租選填、錯誤連到欄位。
const PROPERTY = { name: '大安區兩房', address: '某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const NOW = new Date('2026-12-21T12:00:00+08:00');

function view(type: Contract['contract_type'], review: Partial<Parameters<typeof DraftFormView>[0]['review']> = {}, on: string | null = null) {
  const contract = { id: 'C1', contract_type: type, status: 'draft', fields: initialFieldsFor(type, { property: PROPERTY }), review_delivered_on: on, signing_method: 'online', signature_fields: [] } as unknown as Contract;
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields: initialDraftFields(contract),
      contractType: type,
      missingIds: new Set<string>(),
      touchedIds: new Set<string>(),
      disabled: false,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on, at: on ? '2026-12-21T02:30:00.000Z' : null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: NOW, method: 'online', onRecord: () => undefined, onEdit: () => undefined, ...review },
    }),
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('交付日欄', () => {
  it('日期欄上限是今天，預設空白', () => {
    const html = view('lease');
    expect(html).toMatch(/<input[^>]*id="f-review-delivery"[^>]*max="2026-12-21"|<input[^>]*max="2026-12-21"[^>]*id="f-review-delivery"/);
    expect(html).not.toMatch(/id="f-review-delivery"[^>]*value="2/);
  });

  it('已記錄：常駐顯示交付日、可簽日、記錄時間（台北）', () => {
    const t = text(view('lease', {}, '2026-12-20'));
    expect(t).toContain('2026 年 12 月 20 日');
    expect(t).toContain('最早 12 月 24 日能送簽');
    expect(t).toContain('2026-12-21 10:30');
    expect(t).toContain('審閱期還沒滿');
  });

  it('包租：不顯示可簽日與必填說明，說明能選填', () => {
    const t = text(view('master_lease', {}, '2026-12-20'));
    expect(t).toContain('2026 年 12 月 20 日');
    expect(t).not.toContain('能送簽');
    expect(t).toContain('包租合約不必記錄交付日');
    expect(t).not.toContain('記錄後才能送簽');
  });

  it('被清空：顯示「內容已改動，請重新記錄交付日」，不顯示舊的交付日', () => {
    const t = text(view('lease', { cleared: true }));
    expect(t).toContain('內容已改動，請重新記錄交付日');
    expect(t).not.toContain('最早');
  });

  it('內容改動過（#1312）：日期欄的下限是最後改動日，欄位旁說明原因與最早能填的日期', () => {
    const html = view('lease', { cleared: true, earliest: '2026-12-20' });
    expect(html).toMatch(/<input[^>]*id="f-review-delivery"[^>]*min="2026-12-20"|<input[^>]*min="2026-12-20"[^>]*id="f-review-delivery"/);
    const t = text(html);
    expect(t).toContain('契約內容在交付後於 2026 年 12 月 20 日 改動過');
    expect(t).toContain('交付日最早能填這一天');
  });

  it('沒改動過（沒有下限）：不設 min，也沒有最早能填的說明', () => {
    const html = view('lease');
    expect(html).not.toMatch(/id="f-review-delivery"[^>]*min=|min="[^"]*"[^>]*id="f-review-delivery"/);
    expect(text(html)).not.toContain('最早能填');
  });

  it('有下限：「最早能填」說明有 id，日期欄的 aria-describedby 引用它（#1312）', () => {
    const html = view('lease', { earliest: '2026-12-20' });
    const input = /<input[^>]*id="f-review-delivery"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).toMatch(/aria-describedby="[^"]*\bf-review-delivery-earliest\b[^"]*"/);
    expect(html).toMatch(/<p[^>]*id="f-review-delivery-earliest"[^>]*>[^<]*最早能填/);
  });

  it('沒有下限：aria-describedby 不引用不存在的 id', () => {
    const html = view('lease');
    const input = /<input[^>]*id="f-review-delivery"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).not.toContain('f-review-delivery-earliest');
    expect(html).not.toContain('id="f-review-delivery-earliest"');
  });

  it('沒有被清空時不顯示改動提示', () => {
    expect(text(view('lease'))).not.toContain('內容已改動');
  });

  it('錯誤用 role=alert，欄位 aria-invalid 並連到錯誤文字', () => {
    const html = view('lease', { error: '交付日不得晚於今天，請選擇今天或更早的日期。' });
    expect(html).toContain('role="alert"');
    expect(html).toContain('aria-invalid="true"');
    const input = /<input[^>]*id="f-review-delivery"[^>]*>/.exec(html)?.[0] ?? '';
    expect(input).toContain('f-review-delivery-error');
    expect(html).toContain('id="f-review-delivery-error"');
  });

  it('沒有錯誤時欄位不帶 aria-invalid', () => {
    expect(/<input[^>]*id="f-review-delivery"[^>]*>/.exec(view('lease'))?.[0]).not.toContain('aria-invalid');
  });

  it('沒有略過或縮短審閱期的入口', () => {
    expect(view('lease')).not.toMatch(/略過|縮短|跳過/);
  });
});
