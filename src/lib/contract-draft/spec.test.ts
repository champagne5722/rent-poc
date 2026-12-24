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

// #1313：委託管理的租賃單位標示在草稿能填，送簽前缺的項目連到欄位。
describe('委託管理的標示欄位（#1313）', () => {
  const idsOf = (c: Contract) => specFields(buildDraftSpec(c, ITEMS)).map((f) => f.path.join('.'));
  const withUnit = (patch: Record<string, unknown>, version = 5) => {
    const base = draft('management');
    return { ...base, fields: { ...base.fields, templateVersion: version, units: { P1: { hasEncumbrance: false, ...patch } } } } as unknown as Contract;
  };

  it('每個租賃單位有地號、總面積、主建物、附屬建物、共有部分、車位有無，選有車位時多出汽車與機車車位數', () => {
    expect(idsOf(withUnit({}))).toEqual(expect.arrayContaining(['units.P1.lotNo', 'units.P1.totalArea', 'units.P1.mainBuilding', 'units.P1.accessoryBuilding', 'units.P1.commonPart', 'units.P1.hasParking']));
    const visible = (c: Contract) =>
      specFields(buildDraftSpec(c, ITEMS))
        .filter((f) => !f.visible || f.visible(c.fields as never))
        .map((f) => f.path.join('.'));
    expect(visible(withUnit({}))).not.toContain('units.P1.parkingCars');
    expect(visible(withUnit({ hasParking: true }))).toEqual(expect.arrayContaining(['units.P1.parkingCars', 'units.P1.parkingMotorcycles']));
  });

  it('剛建立的 v5 草稿：地號、面積、車位的缺項都連得到欄位', () => {
    const contract = withUnit({});
    const missing = missingFieldsForSendOf(contract, { mandateItems: ITEMS });
    for (const label of ['一號房的基地坐落地號', '一號房的專有部分面積共計', '一號房的主建物面積與用途', '一號房有無車位']) {
      expect(missing, label).toContain(label);
      expect(blockerAnchor(contract, ITEMS, `${label}還沒填`), label).not.toBeNull();
    }
    expect(blockerAnchor(contract, ITEMS, '一號房的基地坐落地號還沒填')).toBe('f-units-P1-lotNo');
  });

  it('選有車位後的缺項與格式問題也連得到欄位', () => {
    const contract = withUnit({ hasParking: true, parkingCars: 0, parkingMotorcycles: 0, totalArea: 0 });
    const labels = [...missingFieldsForSendOf(contract, { mandateItems: ITEMS })].filter((l) => l.includes('一號房'));
    expect(labels).toContain('一號房選了有車位，汽車與機車車位數不可都是 0');
    expect(labels).toContain('一號房的專有部分面積共計（須大於 0）');
    for (const label of labels) {
      if (label.includes('他項') || label.includes('建號') || label.includes('權利範圍') || label.includes('查封') || label.includes('委託管理範圍')) continue;
      expect(blockerAnchor(contract, ITEMS, `${label}還沒填`), label).not.toBeNull();
    }
  });

  it('v5：地號、面積、主建物、車位有無是必填，附屬建物與共有部分是選填；v4 以下全部是選填', () => {
    const fieldOf = (c: Contract, key: string) => specFields(buildDraftSpec(c, ITEMS)).find((f) => f.path.join('.') === `units.P1.${key}`)!;
    for (const key of ['lotNo', 'totalArea', 'mainBuilding', 'hasParking']) expect(fieldOf(withUnit({}), key).optional, key).toBeFalsy();
    for (const key of ['accessoryBuilding', 'commonPart']) expect(fieldOf(withUnit({}), key).optional, key).toBe(true);
    for (const key of ['lotNo', 'totalArea', 'mainBuilding', 'hasParking', 'accessoryBuilding', 'commonPart']) expect(fieldOf(withUnit({}, 4), key).optional, key).toBe(true);
  });

  it('現況確認書欄位帶備註字數上限：v5 是 200 字，v4 是 30 字', () => {
    const annexOf = (c: Contract) => specFields(buildDraftSpec(c, ITEMS)).find((f) => f.kind === 'status-annex')!;
    expect(annexOf(withUnit({})).max).toBe(200);
    expect(annexOf(withUnit({}, 4)).max).toBe(30);
  });
});

describe('包租契約書的立約日（#1315）', () => {
  const withMethod = (signing_method: 'online' | 'paper' | null, templateVersion?: number) => {
    const c = draft('master_lease', templateVersion ? { templateVersion } : {});
    return { ...c, signing_method } as Contract;
  };
  const hasDateField = (c: Contract) => specFields(buildDraftSpec(c, null)).some((f) => f.path.join('.') === 'contractDate');

  it('範本 v5：只有紙本簽署有立約日的欄位，缺漏連到它', () => {
    const paper = withMethod('paper');
    expect(hasDateField(paper)).toBe(true);
    expect(missingFieldsForSendOf(paper)).toContain('立約日');
    expect(blockerAnchor(paper, null, '立約日還沒填')).toBe('f-contractDate');
  });

  it('範本 v5：線上簽署與還沒選簽署方式，不顯示也不要求立約日', () => {
    for (const method of ['online', null] as const) {
      const c = withMethod(method);
      expect(hasDateField(c), String(method)).toBe(false);
      expect(missingFieldsForSendOf(c), String(method)).not.toContain('立約日');
    }
  });

  it('範本 v4 的舊草稿照舊：一律有立約日的欄位，也要求填', () => {
    for (const method of ['online', 'paper', null] as const) {
      const c = withMethod(method, 4);
      expect(hasDateField(c), String(method)).toBe(true);
      expect(missingFieldsForSendOf(c), String(method)).toContain('立約日');
    }
  });
});
