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

function view(over: Record<string, unknown>, missing: string[], touched: string[]) {
  const contract = { id: 'C1', contract_type: 'lease', status: 'draft', fields: { ...initialFieldsFor('lease', { property: PROPERTY }), ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields: contract.fields as never,
      contractType: 'lease',
      missingIds: new Set(missing),
      touchedIds: new Set(touched),
      disabled: false,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on: null, at: null, cleared: false, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), onRecord: () => undefined, onEdit: () => undefined },
    }),
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('承租人欄位旁的原因（#1281）', () => {
  it('姓名沒填：欄位旁寫「承租人姓名還沒填」，欄位標為無效並指向這句話', () => {
    const html = view({ tenantName: '' }, ['f-tenantName'], ['f-tenantName']);
    expect(text(html)).toContain('承租人姓名還沒填');
    expect(html).toMatch(/<input[^>]*id="f-tenantName"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*id="f-tenantName"/);
    expect(html).toContain('id="f-tenantName-msg"');
  });

  it('Email 沒填：寫還沒填', () => {
    const html = view({ tenantEmail: '' }, ['f-tenantEmail'], ['f-tenantEmail']);
    expect(text(html)).toContain('承租人 Email還沒填');
  });

  it('Email 格式不符：寫出格式不符與範例，不寫還沒填', () => {
    const html = view({ tenantEmail: 'chen-at-example' }, ['f-tenantEmail'], ['f-tenantEmail']);
    expect(text(html)).toContain('承租人 Email格式不符');
    expect(text(html)).toContain('name@example.com');
    expect(text(html)).not.toContain('承租人 Email還沒填');
    expect(html).toMatch(/<input[^>]*id="f-tenantEmail"[^>]*aria-invalid="true"|<input[^>]*aria-invalid="true"[^>]*id="f-tenantEmail"/);
  });

  it('還沒碰過的欄位，剛打開時不報錯', () => {
    const html = view({ tenantName: '', tenantEmail: '' }, ['f-tenantName', 'f-tenantEmail'], []);
    expect(text(html)).not.toContain('還沒填');
    expect(html).not.toContain('aria-invalid');
  });

  it('填對之後不再顯示原因', () => {
    const html = view({ tenantName: '陳小姐', tenantEmail: 'chen@example.com' }, [], ['f-tenantName', 'f-tenantEmail']);
    expect(text(html)).not.toContain('還沒填');
    expect(text(html)).not.toContain('格式不符');
  });
});
