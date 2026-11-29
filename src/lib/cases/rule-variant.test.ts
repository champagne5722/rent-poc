import { describe, expect, it } from 'vitest';
import { caseRuleVariantOf, handoverCertificateRequired, isManagerOperated, type CaseRuleVariant } from './rule-variant';

// 資料上的組合（ADR-0030 決議 3）：只有租賃案件有業務類型，包租案件與轉租案件的業務類型是 NULL。
describe('caseRuleVariantOf', () => {
  it.each([
    ['租賃案件（自管）', 'lease', 'self_managed', 'lease_self_managed'],
    ['租賃案件（代管）', 'lease', 'managed', 'lease_managed'],
    ['包租案件', 'master_lease', null, 'master_lease'],
    ['轉租案件', 'sublease', null, 'sublease'],
    ['委託管理案件', 'management', null, 'management'],
  ] as const)('%s', (_name, caseKind, businessType, expected) => {
    expect(caseRuleVariantOf({ caseKind, businessType })).toBe(expected);
  });

  it('包租、轉租與委託管理案件不看業務類型欄位', () => {
    for (const businessType of ['self_managed', 'managed', null] as const) {
      expect(caseRuleVariantOf({ caseKind: 'master_lease', businessType })).toBe('master_lease');
      expect(caseRuleVariantOf({ caseKind: 'sublease', businessType })).toBe('sublease');
      expect(caseRuleVariantOf({ caseKind: 'management', businessType })).toBe('management');
    }
  });

  it('租賃案件沒有業務類型時丟 RangeError，不猜也不放行', () => {
    expect(() => caseRuleVariantOf({ caseKind: 'lease', businessType: null })).toThrow(RangeError);
  });

  it('不認得的案件種類丟 RangeError', () => {
    expect(() => caseRuleVariantOf({ caseKind: 'foo' as never, businessType: null })).toThrow(RangeError);
  });
});

describe('isManagerOperated', () => {
  it.each([
    ['lease_self_managed', false],
    ['lease_managed', true],
    ['master_lease', false],
    ['sublease', true],
    ['management', false],
  ] as [CaseRuleVariant, boolean][])('%s → %s', (variant, expected) => {
    expect(isManagerOperated(variant)).toBe(expected);
  });
});

describe('handoverCertificateRequired（規則表版本 3：業者主辦的案件，點交證明要管理人員簽章）', () => {
  it.each([
    ['lease_self_managed', false],
    ['lease_managed', true],
    ['master_lease', true],
    ['sublease', true],
    ['management', false],
  ] as [CaseRuleVariant, boolean][])('%s → %s', (variant, expected) => {
    expect(handoverCertificateRequired(variant)).toBe(expected);
  });

  it('包租案件的退還證明與社宅旗標仍沿用自管：isManagerOperated 不變', () => {
    expect(isManagerOperated('master_lease')).toBe(false);
  });
});
