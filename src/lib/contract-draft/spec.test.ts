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

  it('租賃：租金、租期有可填的欄位，當事人是唯讀', () => {
    const spec = buildDraftSpec(draft('lease'), null);
    const ids = specFields(spec).map((f) => f.path.join('.'));
    expect(ids).toEqual(expect.arrayContaining(['rent', 'deposit', 'startDate', 'endDate', 'payDay', 'extra']));
    expect(ids).not.toContain('landlordName');
    expect(spec.readouts.flatMap((r) => r.rows.map((x) => x.label)).join('|')).toContain('承租人');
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
