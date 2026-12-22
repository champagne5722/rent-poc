import { describe, expect, it } from 'vitest';
import { blankLettingMandate } from '../letting-mandate';
import { initialFieldsFor, missingFieldsForSendOf } from '../contract-types';
import type { MandateItem } from '../mandate-schedule';
import type { Contract } from '../types';
import { annexKindOfBlocker, blockerAnchor, buildDraftSpec, specFields } from './spec';

// 草稿續編的欄位清單（#949）。「必填欄位與舊版一致」的證明：送簽前檢核列出的每一項缺漏，
// 都要有一個能填的欄位，或是明列由平台帶入與委託人自己填的唯讀列；沒有欄位的缺漏項，使用者就送不出簽。

const PROPERTY = { name: '大安區兩房', address: '台北市大安區某路 1 號', type: 'apartment', size: 20, default_rent: null } as never;
const ITEMS: MandateItem[] = [{ propertyId: 'P1', propertyName: '一號房', propertyAddress: '某路 1 號', scopes: [] }];

function draft(type: Contract['contract_type'], over: Record<string, unknown> = {}): Contract {
  const fields =
    type === 'letting_mandate'
      ? { ...blankLettingMandate(), extra: '' }
      : initialFieldsFor(type, type === 'lease' || type === 'master_lease' || type === 'sublease' ? { property: PROPERTY } : {});
  return { id: 'C1', contract_type: type, status: 'draft', fields: { ...fields, ...over }, review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}

describe('草稿欄位清單', () => {
  it.each(['lease', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const)('%s：送簽前每一項缺漏都有去處', (type) => {
    const contract = draft(type);
    const items = type === 'management' ? ITEMS : null;
    const missing = missingFieldsForSendOf(contract, items ? { mandateItems: items } : undefined);
    expect(missing.length).toBeGreaterThan(0);
    const unplaced = missing.filter((label) => blockerAnchor(contract, items, `${label}還沒填`) === null && annexKindOfBlocker(label) === null);
    expect(unplaced).toEqual([]);
  });

  it('租賃：租金、租期有可填的欄位，出租人是唯讀', () => {
    const spec = buildDraftSpec(draft('lease'), null);
    const ids = specFields(spec).map((f) => f.path.join('.'));
    expect(ids).toEqual(expect.arrayContaining(['rent', 'deposit', 'startDate', 'endDate', 'payDay', 'extra']));
    expect(ids).not.toContain('landlordName');
    expect(spec.readouts.flatMap((r) => r.rows.map((x) => x.label)).join('|')).toContain('出租人');
  });

  it('同一個缺漏項指到正確的欄位', () => {
    const c = draft('lease');
    expect(blockerAnchor(c, null, '月租金還沒填')).toBe('f-rent');
    expect(blockerAnchor(c, null, '租期迄日（不得早於起日）還沒填')).toBe('f-endDate');
  });

  it('找不到對應欄位的項目回 null', () => {
    expect(blockerAnchor(draft('lease'), null, '簽署順序算不出來')).toBeNull();
  });

  it('委託管理：選了轉帳、代收與他項權利後多出來的缺漏項也有欄位', () => {
    const base = draft('management');
    const contract = {
      ...base,
      fields: {
        ...base.fields,
        managementTerms: { feePayMethods: ['transfer', 'other'], optionalItems: ['rent_collection', 'deposit_collection'] },
        units: { P1: { hasEncumbrance: true, range: 'part' } },
      },
    } as unknown as Contract;
    const missing = missingFieldsForSendOf(contract, { mandateItems: ITEMS });
    expect(missing.join('|')).toContain('報酬轉帳的帳號');
    const unplaced = missing.filter((label) => blockerAnchor(contract, ITEMS, `${label}還沒填`) === null);
    expect(unplaced).toEqual([]);
  });
});

// 承租人的姓名與 Email 在草稿能填（#1281）。出租人、屋主與受託業者仍由平台帶入，唯讀。
describe('承租人欄位（#1281）', () => {
  const partyRows = (c: Contract) => buildDraftSpec(c, null).readouts.find((r) => r.id === 'parties')!.rows.map((r) => r.label);

  it.each(['lease', 'sublease'] as const)('%s：草稿有承租人姓名與 Email 兩個欄位，Email 是 email 型', (type) => {
    const fields = specFields(buildDraftSpec(draft(type), null));
    const name = fields.find((f) => f.id === 'f-tenantName');
    const email = fields.find((f) => f.id === 'f-tenantEmail');
    expect(name).toMatchObject({ path: ['tenantName'], label: '承租人姓名', kind: 'text' });
    expect(email).toMatchObject({ path: ['tenantEmail'], label: '承租人 Email', kind: 'email' });
  });

  it.each(['lease', 'sublease'] as const)('%s：唯讀區只剩甲方，說明文字和可改的範圍一致', (type) => {
    const c = draft(type);
    const rows = partyRows(c);
    expect(rows.join('|')).not.toContain('承租人');
    expect(rows).toHaveLength(2);
    const note = buildDraftSpec(c, null).readouts.find((r) => r.id === 'parties')!.note!;
    expect(note).toContain('不能修改');
    expect(note).toContain('承租人');
    expect(note).not.toBe('當事人由建立案件時帶入，草稿不能修改。');
  });

  it.each(['lease', 'sublease'] as const)('%s：送簽前缺承租人姓名與 Email 時，連到欄位', (type) => {
    const c = draft(type);
    expect(blockerAnchor(c, null, '承租人姓名還沒填')).toBe('f-tenantName');
    expect(blockerAnchor(c, null, '承租人 Email還沒填')).toBe('f-tenantEmail');
  });

  it('轉租：承租人欄位和通訊地址在同一區，區塊維持原位置', () => {
    const sections = buildDraftSpec(draft('sublease'), null).sections;
    expect(sections.slice(0, 3).map((s) => s.id)).toEqual(['term', 'money', 'subtenant']);
    expect(sections[2].fields.map((f) => f.id)).toEqual(['f-tenantName', 'f-tenantEmail', 'f-terms-partyB-mailingAddress']);
  });

  it('租賃：租賃期間、租金與押金在前，承租人區接在租金與押金之後', () => {
    expect(buildDraftSpec(draft('lease'), null).sections.slice(0, 3).map((s) => s.id)).toEqual(['term', 'money', 'tenant']);
  });

  it('姓名與 Email 有具體的 autocomplete，用區段名稱避免帶入操作者自己的資料', () => {
    const fields = specFields(buildDraftSpec(draft('lease'), null));
    expect(fields.find((f) => f.id === 'f-tenantName')?.autoComplete).toBe('section-tenant name');
    expect(fields.find((f) => f.id === 'f-tenantEmail')?.autoComplete).toBe('section-tenant email');
  });

  it.each([
    ['signing', '不動產說明書還在簽署中，不能改出租人與承租人。請先撤回不動產說明書'],
    ['completed', '出租人與承租人已簽署不動產說明書，不能換人。要換人時請放棄案件，再重新擬約'],
  ] as const)('不動產說明書%s：承租人留在唯讀區，說明寫出原因與做法，存檔內容不含承租人', (tenantLock, sentence) => {
    const c = draft('lease');
    const spec = buildDraftSpec(c, null, { tenantLock });
    expect(specFields(spec).map((f) => f.path[0])).not.toContain('tenantName');
    expect(specFields(spec).map((f) => f.path[0])).not.toContain('tenantEmail');
    const parties = spec.readouts.find((r) => r.id === 'parties')!;
    expect(parties.rows).toHaveLength(4);
    expect(parties.note).toContain(sentence);
    expect(blockerAnchor(c, null, '承租人姓名還沒填', { tenantLock })).toBe('r-b-name');
  });

  it('包租：乙方是業者自己，維持唯讀，四列都在', () => {
    const c = draft('master_lease');
    expect(specFields(buildDraftSpec(c, null)).map((f) => f.path[0])).not.toContain('tenantName');
    expect(partyRows(c)).toHaveLength(4);
    // 乙方由執業人員簽章區選的當事人簽署人帶入，缺項連到那一區（#1282）
    expect(blockerAnchor(c, null, '包租業姓名還沒填')).toBe('practitioner-area');
  });

  it('離開草稿後：承租人回到唯讀列，沒有欄位', () => {
    const c = { ...draft('lease'), status: 'awaiting_tenant' } as Contract;
    expect(specFields(buildDraftSpec(c, null)).map((f) => f.path[0])).not.toContain('tenantName');
    expect(partyRows(c)).toHaveLength(4);
    expect(buildDraftSpec(c, null).readouts.find((r) => r.id === 'parties')!.note).toBe('合約已離開草稿，當事人不能修改。');
  });
});
