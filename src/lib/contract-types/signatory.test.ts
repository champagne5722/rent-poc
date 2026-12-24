import { describe, expect, it } from 'vitest';
import type { ContractFields } from '../types';
import { keepStoredSignatory, practiceRoleOf, printedPartyName, signatoryLine, signatoryNameOf, signerOf, withSignatory, withSignatoryName } from './signatory';

// 業者那一方的當事人名稱與簽署人姓名分成兩個欄位（#1287）。

const COMPANY = '北辰租賃住宅管理股份有限公司';

const master = (over: Record<string, unknown> = {}) =>
  ({
    contract_type: 'master_lease',
    fields: {
      landlordName: '林屋主',
      landlordEmail: 'owner@example.com',
      tenantName: COMPANY,
      tenantEmail: 'wang@beichen.example.com',
      terms: { partyB: { entityName: COMPANY, taxId: '11111111', signatoryName: '王建國' } },
      ...over,
    },
  }) as { contract_type: 'master_lease'; fields: ContractFields };

const sublease = () =>
  ({
    contract_type: 'sublease',
    fields: {
      landlordName: COMPANY,
      landlordEmail: 'wang@beichen.example.com',
      tenantName: '王租客',
      tenantEmail: 'tenant@example.com',
      terms: { partyA: { entityName: COMPANY, signatoryName: '王建國' } },
    },
  }) as { contract_type: 'sublease'; fields: ContractFields };

const management = () =>
  ({
    contract_type: 'management',
    fields: {
      mandatorName: '陳屋主',
      mandatorEmail: 'owner@example.com',
      mandataryName: COMPANY,
      mandataryEmail: 'wang@beichen.example.com',
      mandatary: { entityName: COMPANY, signatoryName: '王建國' },
    },
  }) as { contract_type: 'management'; fields: ContractFields };

describe('業者是哪一方', () => {
  it.each([
    ['master_lease', 'party_b'],
    ['sublease', 'party_a'],
    ['management', 'party_b'],
    ['letting_mandate', 'party_b'],
    ['lease', null],
  ] as const)('%s：%s', (type, role) => {
    expect(practiceRoleOf(type)).toBe(role);
  });
});

describe('簽署人與當事人是兩個名字', () => {
  it.each([
    ['包租（乙方）', master(), 'party_b'],
    ['轉租（甲方）', sublease(), 'party_a'],
    ['委託管理（乙方）', management(), 'party_b'],
  ] as const)('%s：當事人是公司，簽署人是自然人，Email 是簽署人的', (_label, contract, role) => {
    expect(printedPartyName(contract, role)).toBe(COMPANY);
    expect(signerOf(contract, role)).toEqual({ name: '王建國', email: 'wang@beichen.example.com' });
    expect(signatoryLine(contract, role)).toBe('簽署人：王建國');
  });

  it('屋主那一方沒有簽署人姓名，簽署的人就是當事人', () => {
    const contract = master();
    expect(signatoryNameOf(contract, 'party_a')).toBeUndefined();
    expect(signerOf(contract, 'party_a')).toEqual({ name: '林屋主', email: 'owner@example.com' });
    expect(printedPartyName(contract, 'party_a')).toBe('林屋主');
    expect(signatoryLine(contract, 'party_a')).toBeNull();
  });

  it('舊資料（還沒有簽署人姓名）：當事人欄位當簽署人，契約本文與附件原樣印欄位的值（ADR-0006）', () => {
    const legacy = master({ tenantName: '王建國', terms: { partyB: { entityName: COMPANY } } });
    expect(signerOf(legacy, 'party_b')).toEqual({ name: '王建國', email: 'wang@beichen.example.com' });
    expect(printedPartyName(legacy, 'party_b')).toBe('王建國');
    expect(signatoryLine(legacy, 'party_b')).toBeNull();
  });

  it('簽署人姓名是空字串：簽署人姓名是空的，不退回當事人欄位', () => {
    const none = master({ terms: { partyB: { entityName: COMPANY, signatoryName: '' } } });
    expect(signatoryNameOf(none, 'party_b')).toBe('');
    expect(signerOf(none, 'party_b').name).toBe('');
    expect(signatoryLine(none, 'party_b')).toBeNull();
  });

  it('租賃合約沒有業者那一方', () => {
    const lease = { contract_type: 'lease', fields: { landlordName: '林屋主', landlordEmail: 'a@example.com', tenantName: '王租客', tenantEmail: 'b@example.com' } } as {
      contract_type: 'lease';
      fields: ContractFields;
    };
    expect(signerOf(lease, 'party_b')).toEqual({ name: '王租客', email: 'b@example.com' });
    expect(printedPartyName(lease, 'party_b')).toBe('王租客');
  });
});

describe('選定簽署人之後帶入合約', () => {
  it('包租：Email 與簽署人姓名寫進欄位，當事人名稱不動', () => {
    const next = withSignatory(master({ tenantName: '', terms: { partyB: { entityName: COMPANY } } }), 'party_b', { name: '李建華', email: 'li@beichen.example.com' });
    expect(next).toMatchObject({ tenantName: '', tenantEmail: 'li@beichen.example.com', terms: { partyB: { entityName: COMPANY, signatoryName: '李建華' } } });
  });

  it('轉租：簽署人姓名寫在 terms.partyA', () => {
    const next = withSignatory(sublease(), 'party_a', { name: '李建華', email: 'li@beichen.example.com' });
    expect(next).toMatchObject({ landlordName: COMPANY, landlordEmail: 'li@beichen.example.com', terms: { partyA: { signatoryName: '李建華' } } });
  });

  it('委託管理：簽署人姓名寫在 mandatary', () => {
    const next = withSignatory(management(), 'party_b', { name: '李建華', email: 'li@beichen.example.com' });
    expect(next).toMatchObject({ mandataryName: COMPANY, mandataryEmail: 'li@beichen.example.com', mandatary: { entityName: COMPANY, signatoryName: '李建華' } });
  });

  it('寫入或拿掉簽署人姓名：其他欄位不動，不是業者那一方原樣回傳', () => {
    expect(withSignatoryName(management(), 'party_b', '李建華')).toMatchObject({ mandataryEmail: 'wang@beichen.example.com', mandatary: { entityName: COMPANY, signatoryName: '李建華' } });
    expect((withSignatoryName(sublease(), 'party_a', undefined) as unknown as { terms: { partyA: Record<string, unknown> } }).terms.partyA).toEqual({ entityName: COMPANY });
    const other = sublease();
    expect(withSignatoryName(other, 'party_b', '李建華')).toBe(other.fields);
  });
});

describe('請求帶了整份欄位時，簽署人姓名用儲存的', () => {
  it('包租：請求裡的簽署人姓名與其他欄位照收，簽署人姓名換回儲存的', () => {
    const stored = master();
    const sent = { ...stored.fields, extra: '新的約定', terms: { partyB: { entityName: '假公司', signatoryName: '冒名者' } } } as unknown as ContractFields;
    const kept = keepStoredSignatory(stored, sent) as unknown as { extra: string; terms: { partyB: { entityName: string; signatoryName?: string } } };
    expect(kept.extra).toBe('新的約定');
    expect(kept.terms.partyB.signatoryName).toBe('王建國');
  });

  it('儲存的沒有簽署人姓名時，請求裡的也丟掉', () => {
    const stored = master({ terms: { partyB: { entityName: COMPANY } } });
    const sent = { ...stored.fields, terms: { partyB: { signatoryName: '冒名者' } } } as unknown as ContractFields;
    const kept = keepStoredSignatory(stored, sent) as unknown as { terms: { partyB: { signatoryName?: string } } };
    expect(kept.terms.partyB.signatoryName).toBeUndefined();
  });
});
