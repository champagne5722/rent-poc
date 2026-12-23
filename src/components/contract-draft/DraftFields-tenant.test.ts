// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import type { Contract } from '@/lib/types';
import DraftFormView from './DraftFields';

// 承租人姓名與 Email 欄位旁的原因（#1281）。缺不缺由送簽前檢查與畫面缺項決定（missingIds），這裡只決定欄位旁怎麼寫。

const PROPERTY = { name: '大安區兩房', address: '某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;

function view(over: Record<string, unknown>, missing: string[], touched: string[], extra: Record<string, unknown> = {}) {
  const contract = { id: 'C1', contract_type: 'lease', status: 'draft', fields: { ...initialFieldsFor('lease', { property: PROPERTY }), ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields: contract.fields as never,
      contractType: 'lease',
      missingIds: new Set(missing),
      touchedIds: new Set(touched),
      disabled: false,
      ...extra,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on: null, at: null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), method: 'online', onRecord: () => undefined, onEdit: () => undefined },
    }),
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');
const inputOf = (html: string, id: string) => html.match(new RegExp(`<input[^>]*id="${id}"[^>]*>`))?.[0] ?? '';

describe('承租人欄位旁的原因（#1281）', () => {
  it('姓名沒填：欄位旁寫「承租人姓名還沒填」，欄位標為無效，aria-describedby 指到那句話', () => {
    const html = view({ tenantName: '' }, ['f-tenantName'], ['f-tenantName']);
    expect(text(html)).toContain('承租人姓名還沒填');
    const input = inputOf(html, 'f-tenantName');
    expect(input).toContain('aria-invalid="true"');
    expect(input).toContain('aria-describedby="f-tenantName-msg"');
    expect(html).toMatch(/<p id="f-tenantName-msg"[^>]*>承租人姓名還沒填/);
  });

  it('Email 沒填：寫「承租人 Email 還沒填」', () => {
    const html = view({ tenantEmail: '' }, ['f-tenantEmail'], ['f-tenantEmail']);
    expect(text(html)).toContain('承租人 Email 還沒填');
    expect(inputOf(html, 'f-tenantEmail')).toContain('aria-describedby="f-tenantEmail-msg"');
  });

  it('Email 格式不符：寫出格式不對與範例，不寫還沒填', () => {
    const html = view({ tenantEmail: 'chen-at-example' }, ['f-tenantEmail'], ['f-tenantEmail']);
    expect(text(html)).toContain('承租人 Email 的格式不對，請填完整的 Email，例如 name@example.com');
    expect(text(html)).not.toContain('還沒填');
    expect(html).toMatch(/<p id="f-tenantEmail-msg"[^>]*>承租人 Email 的格式不對/);
    expect(inputOf(html, 'f-tenantEmail')).toContain('aria-invalid="true"');
  });

  it('還沒碰過的欄位，剛打開時不報錯', () => {
    const html = view({ tenantName: '', tenantEmail: '' }, ['f-tenantName', 'f-tenantEmail'], []);
    expect(text(html)).not.toContain('還沒填');
    expect(html).not.toContain('aria-invalid');
  });

  it('重新輸入途中（欄位不在已碰過的集合）：不顯示新的錯誤', () => {
    const html = view({ tenantEmail: 'c' }, ['f-tenantEmail'], ['f-tenantName']);
    expect(text(html)).not.toContain('格式不對');
    expect(inputOf(html, 'f-tenantEmail')).not.toContain('aria-invalid');
  });

  it('填對之後不再顯示原因', () => {
    const html = view({ tenantName: '陳小姐', tenantEmail: 'chen@example.com' }, [], ['f-tenantName', 'f-tenantEmail']);
    expect(text(html)).not.toContain('還沒填');
    expect(text(html)).not.toContain('格式不對');
  });

  it('後端把 Email 換成案件更正後的值：欄位旁說明，並指向案件成員', () => {
    const html = view({ tenantEmail: 'fixed@example.com' }, [], [], { tenantEmailNotice: '這位承租人的 Email 已在案件更正成 fixed@example.com。要改，請到案件的案件成員更正。' });
    expect(html).toMatch(/<p id="f-tenantEmail-notice"[^>]*role="status"[^>]*>這位承租人的 Email 已在案件更正成 fixed@example.com/);
    expect(inputOf(html, 'f-tenantEmail')).toContain('f-tenantEmail-notice');
  });
});
