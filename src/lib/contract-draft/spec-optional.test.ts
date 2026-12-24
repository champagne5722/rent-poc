import { describe, expect, it } from 'vitest';
import { blankLettingMandate } from '../letting-mandate';
import { initialFieldsFor, missingFieldsForSendOf } from '../contract-types';
import type { Contract } from '../types';
import { blockerAnchor, buildDraftSpec, specFields } from './spec';

// 新版草稿續編頁補舊精靈的選填欄位（#1122）。欄位清單與出處貼在 #946。
// 選填欄位只出現在畫面，不改送簽前檢查：每個新欄位都必須是選填。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ID = '01HZ0000000000000000ABCDEF';

function draft(type: Contract['contract_type'], over: Record<string, unknown> = {}): Contract {
  const fields =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, ['lease', 'master_lease', 'sublease'].includes(type) ? { property: PROPERTY } : {});
  return { id: ID, contract_type: type, status: 'draft', fields: { ...fields, ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}

const byPath = (c: Contract, path: string) => specFields(buildDraftSpec(c, null)).find((f) => f.path.join('.') === path);
const shown = (c: Contract, path: string) => {
  const f = byPath(c, path);
  return !!f && (f.visible?.(c.fields as unknown as Record<string, unknown>) ?? true);
};

describe('設備附件', () => {
  it.each(['lease', 'master_lease', 'sublease'] as const)('%s 有設備附件欄位，選填，帶合約編號給載入動產用', (type) => {
    const f = byPath(draft(type), 'equipmentAnnex');
    expect(f?.kind).toBe('equipment-annex');
    expect(f?.optional).toBe(true);
    expect(f?.contractId).toBe(ID);
  });
  it('租賃範本 v1 的設備寫在本文，不給編輯', () => {
    expect(byPath(draft('lease', { templateVersion: 1 }), 'equipmentAnnex')).toBeUndefined();
  });
  it('委託管理與委託租賃沒有設備附件欄位', () => {
    expect(byPath(draft('management'), 'equipmentAnnex')).toBeUndefined();
    expect(byPath(draft('letting_mandate'), 'equipmentAnnex')).toBeUndefined();
  });
});

describe('包租與轉租的租賃範圍', () => {
  it.each(['master_lease', 'sublease'] as const)('%s：範圍選填，一部才顯示房間與位置', (type) => {
    expect(byPath(draft(type), 'terms.scope')?.optional).toBe(true);
    expect(shown(draft(type), 'terms.scopeNote')).toBe(false);
    expect(shown(draft(type, { terms: { scope: 'part' } }), 'terms.scopeNote')).toBe(true);
  });
  it('租賃沒有租賃範圍', () => {
    expect(byPath(draft('lease'), 'terms.scope')).toBeUndefined();
  });
});

describe('委託管理的電子通知與審閱日數', () => {
  it('審閱日數至少 3 日，選填', () => {
    const f = byPath(draft('management'), 'managementTerms.reviewDays');
    expect(f).toMatchObject({ kind: 'number', min: 3, optional: true });
  });
  it('業者只勾受託人的電子郵件與站內通知，共 2 個選填勾選；委託人的部分由委託人本人選（#1321）', () => {
    for (const way of ['email', 'platform']) {
      expect(byPath(draft('management'), `managementTerms.electronicNotice.mandatary.${way}`)).toMatchObject({ kind: 'check', optional: true });
      expect(byPath(draft('management'), `managementTerms.electronicNotice.mandator.${way}`)).toBeUndefined();
    }
  });
  it('審閱日數不到 3 日的缺項連到審閱日數欄位', () => {
    expect(blockerAnchor(draft('management'), null, '審閱日數（至少 3 日）')).toBe('f-managementTerms-reviewDays');
  });
});

describe('委託租賃的車位、其他使用範圍與附屬設備', () => {
  const parked = { parking: { position: null, access: null, accessLevel: '', kind: null, level: '', number: '' } };
  it('有車位的勾選是選填；沒有車位時不顯示車位細項', () => {
    expect(byPath(draft('letting_mandate'), 'parking')).toMatchObject({ kind: 'presence', optional: true });
    for (const p of ['parking.position', 'parking.level', 'parking.number', 'parking.access', 'parking.accessLevel', 'parking.kind', 'use.parking']) {
      expect(shown(draft('letting_mandate'), p)).toBe(false);
      expect(shown(draft('letting_mandate', parked), p)).toBe(true);
    }
  });
  it('車位的使用時間只在選「日間或夜間」時顯示', () => {
    expect(shown(draft('letting_mandate', { ...parked, use: { ...blankLettingMandate().use, parking: 'whole' } }), 'use.parkingTime')).toBe(false);
    expect(shown(draft('letting_mandate', { ...parked, use: { ...blankLettingMandate().use, parking: 'part_time' } }), 'use.parkingTime')).toBe(true);
  });
  it('其他使用範圍與附屬設備清單', () => {
    expect(byPath(draft('letting_mandate'), 'use.other')?.optional).toBe(true);
    expect(byPath(draft('letting_mandate'), 'equipment')).toMatchObject({ kind: 'items', optional: true });
  });
  it('車位的使用範圍與使用時間的缺項連到自己的欄位', () => {
    const c = draft('letting_mandate', { ...parked, use: { ...blankLettingMandate().use, parking: null } });
    expect(blockerAnchor(c, null, '請選車位的使用範圍')).toBe('f-use-parking');
    expect(blockerAnchor(c, null, '請填車位的使用時間')).toBe('f-use-parkingTime');
  });
});

describe('送簽前檢查不變', () => {
  it.each(['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const)('%s：新增的欄位都是選填', (type) => {
    const NEW = ['equipmentAnnex', 'terms.scope', 'terms.scopeNote', 'managementTerms.reviewDays', 'parking', 'use.other', 'equipment', 'use.parking', 'use.parkingTime'];
    const fields = specFields(buildDraftSpec(draft(type), null)).filter((f) => NEW.includes(f.path.join('.')) || f.path.join('.').startsWith('parking.') || f.path.join('.').startsWith('managementTerms.electronicNotice'));
    for (const f of fields) if (f.path.join('.') !== 'use.parking' && f.path.join('.') !== 'use.parkingTime') expect(f.optional).toBe(true);
  });
  it('空草稿的缺漏清單只由既有的檢核決定', () => {
    // 新欄位不得讓清單多出或少掉項目：委託租賃空草稿沒有車位，所以不會多出車位的缺項
    const missing = missingFieldsForSendOf(draft('letting_mandate'));
    expect(missing.join('|')).not.toContain('車位');
  });
});

describe('存檔內容（自動存草稿、重新整理不遺失）', () => {
  it('新欄位的最上層鍵都會送給 PUT，沒有車位送 null', async () => {
    const { draftPayload, setAt } = await import('./values');
    const c = draft('letting_mandate');
    const fields = setAt(c.fields as unknown as Record<string, unknown>, ['equipment'], [{ name: '冷氣', quantity: 2 }]);
    const payload = draftPayload(buildDraftSpec(c, null), fields);
    expect(payload.parking).toBeNull();
    expect(payload.equipment).toEqual([{ name: '冷氣', quantity: 2 }]);
    expect(payload.use).toBeDefined();
  });
  it('包租選一部後，terms 會送出', async () => {
    const { draftPayload, setAt } = await import('./values');
    const c = draft('master_lease');
    const fields = setAt(c.fields as unknown as Record<string, unknown>, ['terms', 'scope'], 'part');
    expect(draftPayload(buildDraftSpec(c, null), fields).terms).toMatchObject({ scope: 'part' });
  });
  it('設備附件與電子通知同意會送出', async () => {
    const { draftPayload, setAt } = await import('./values');
    const l = draft('lease');
    expect(draftPayload(buildDraftSpec(l, null), l.fields as unknown as Record<string, unknown>)).toHaveProperty('equipmentAnnex');
    const m = draft('management');
    const fields = setAt(m.fields as unknown as Record<string, unknown>, ['managementTerms', 'electronicNotice', 'mandatary', 'email'], true);
    expect(draftPayload(buildDraftSpec(m, null), fields).managementTerms).toMatchObject({ electronicNotice: { mandatary: { email: true } } });
  });
});
