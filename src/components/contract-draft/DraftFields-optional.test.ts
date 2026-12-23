// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { initialFieldsFor } from '@/lib/contract-types';
import { blankLettingMandate } from '@/lib/letting-mandate';
import { buildDraftSpec } from '@/lib/contract-draft/spec';
import { initialDraftFields } from '@/lib/contract-draft/values';
import type { Contract } from '@/lib/types';
import DraftFormView from './DraftFields';

// 補上的選填欄位在畫面上能填、非草稿唯讀（#1122）。只排版，存檔流程在 draft-saver 與 lib/contract-draft。

const PROPERTY = { name: '大安區兩房', address: '某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ROW = { movableId: '01JAAAAAAAAAAAAAAAAAAAAAAA', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '日立' };

function view(type: Contract['contract_type'], over: Record<string, unknown> = {}, disabled = false) {
  const base =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, ['lease', 'master_lease', 'sublease'].includes(type) ? { property: PROPERTY } : {});
  const contract = { id: 'C1', contract_type: type, status: 'draft', fields: { ...base, ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
  const fields = initialDraftFields(contract);
  return renderToStaticMarkup(
    createElement(DraftFormView, {
      spec: buildDraftSpec(contract, null),
      fields,
      contractType: type,
      missingIds: new Set<string>(),
      touchedIds: new Set<string>(),
      disabled,
      onChange: () => undefined,
      onTouch: () => undefined,
      review: { on: null, at: null, cleared: false, earliest: null, message: null, error: null, busy: false, today: '2026-12-21', now: new Date('2026-12-21T12:00:00+08:00'), method: 'online', onRecord: () => undefined, onEdit: () => undefined },
    }),
  );
}
const text = (html: string) => html.replace(/<[^>]+>/g, '|');

describe('設備附件', () => {
  it('列出每一列，數量、修繕責任、備註可改', () => {
    const html = view('lease', { equipmentAnnex: [ROW] });
    expect(text(html)).toContain('冷氣');
    expect(html).toContain('aria-label="冷氣的數量"');
    expect(html).toContain('aria-label="冷氣的修繕責任"');
    expect(html).toContain('aria-label="冷氣的備註"');
    expect(html).toContain('aria-label="從附件移除冷氣"');
  });
  it('沒有列時寫「無附屬設備」', () => {
    expect(text(view('lease', { equipmentAnnex: [] }))).toContain('合約會寫「無附屬設備」');
  });
  it('非草稿時全部唯讀', () => {
    const html = view('lease', { equipmentAnnex: [ROW] }, true);
    expect(html).not.toMatch(/<input[^>]*aria-label="冷氣的數量"(?![^>]*disabled)/);
    expect(html).toMatch(/aria-label="從附件移除冷氣"[^>]*disabled|disabled[^>]*aria-label="從附件移除冷氣"/);
  });
});

describe('包租與轉租的租賃範圍', () => {
  it('選一部時顯示房間與位置', () => {
    expect(text(view('sublease', { terms: { scope: 'part' } }))).toContain('一部的房間與位置');
    expect(text(view('sublease', { terms: { scope: 'whole' } }))).not.toContain('一部的房間與位置');
  });
});

describe('委託管理', () => {
  it('有審閱日數與 4 個電子通知勾選', () => {
    const t = text(view('management'));
    expect(t).toContain('審閱日數');
    expect(t).toContain('委託人同意以契約記載的電子郵件信箱作為書面通知');
    expect(t).toContain('受託人同意以平台站內通知作為書面通知');
  });
  it('已同意的勾選顯示成已勾', () => {
    const html = view('management', { managementTerms: { electronicNotice: { mandator: { email: true, platform: false } } } });
    expect(html).toMatch(/id="f-managementTerms-electronicNotice-mandator-email"[^>]*aria-checked="true"|aria-checked="true"[^>]*id="f-managementTerms-electronicNotice-mandator-email"/);
  });
});

describe('委託租賃', () => {
  it('沒車位時只有「有車位」勾選，勾了才出現車位細項', () => {
    expect(text(view('letting_mandate'))).not.toContain('車位位置');
    const parked = { parking: { position: 'under', access: null, accessLevel: '', kind: null, level: 'B1', number: '12' } };
    const t = text(view('letting_mandate', parked));
    expect(t).toContain('車位位置');
    expect(t).toContain('車位的使用範圍');
  });
  it('附屬設備可新增與移除', () => {
    const html = view('letting_mandate', { equipment: [{ name: '洗衣機', quantity: 1 }] });
    expect(html).toContain('aria-label="第 1 項設備的名稱"');
    expect(html).toContain('aria-label="移除第 1 項設備"');
    expect(text(html)).toContain('新增設備');
  });
});
