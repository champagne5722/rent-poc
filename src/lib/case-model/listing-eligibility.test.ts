import { describe, expect, it } from 'vitest';
import { caseModel, type ListingCaseFacts, type ListingFacts } from './index';

// 刊登資格（ADR-0101 決議 2、3、7，ADR-0106 決議 6、10，ADR-0112 決議 4）。

const NOW = new Date('2026-12-17T10:00:00+08:00');
const caseOf = (caseKind: string, over: Partial<ListingCaseFacts> = {}): ListingCaseFacts => ({
  caseId: `${caseKind}-1`, caseKind, state: 'active', termEnd: '2027-12-31', hostOrgId: 'operator', rentalUnitIds: ['U1'], ...over,
});
const FACTS: ListingFacts = {
  orgId: 'operator', rentalUnitId: 'U1', propertyVerified: true, archived: false, ownedByOrg: false, verifiedLicenses: ['management', 'master_lease', 'brokerage'], cases: [],
};
const check = (over: Partial<ListingFacts>) => caseModel.deriveListingEligibility({ ...FACTS, ...over }, NOW);
const NO_RIGHT = { eligible: false, reason: 'no_listing_right' };

describe('刊登資格', () => {
  it('屋主的組織刊登自己的物件', () => {
    expect(check({ orgId: 'owner', ownedByOrg: true, verifiedLicenses: [] })).toEqual({ eligible: true, basis: 'owner', caseId: null, requiresDesignatedBroker: false });
  });

  it('包租業者：包租案件生效才得刊登（條例第 29 條第 1 項）', () => {
    expect(check({ cases: [caseOf('master_lease')] })).toEqual({ eligible: true, basis: 'master_lease', caseId: 'master_lease-1', requiresDesignatedBroker: false });
    // 包租契約書簽完、轉租同意還沒簽時，案件仍是簽署中
    expect(check({ cases: [caseOf('master_lease', { state: 'signing' })] })).toEqual(NO_RIGHT);
  });

  it('包租進入退租：包租業者沒有刊登權，屋主得重新招租', () => {
    const moveOut = caseOf('master_lease', { state: 'move_out' });
    expect(check({ cases: [moveOut] })).toEqual(NO_RIGHT);
    expect(check({ orgId: 'owner', ownedByOrg: true, cases: [moveOut] }).eligible).toBe(true);
  });

  it('經紀業者：委託租賃案件生效，而且必須指定經紀人', () => {
    expect(check({ cases: [caseOf('letting_mandate')] })).toEqual({ eligible: true, basis: 'letting_mandate', caseId: 'letting_mandate-1', requiresDesignatedBroker: true });
  });

  it('委託管理不給刊登權，兼有經紀業資格也一樣', () => {
    expect(check({ cases: [caseOf('management')] })).toEqual(NO_RIGHT);
  });

  it.each([
    ['別家業者主辦的案件', { hostOrgId: 'other' }],
    ['沒有涵蓋這個租賃單位', { rentalUnitIds: ['U2'] }],
    ['委託已終止', { state: 'terminated' as const }],
    ['委託期間已過，排程還沒轉成已到期', { termEnd: '2026-12-16' }],
    ['沒有委託期間的迄日', { termEnd: null }],
  ])('%s：沒有刊登權', (_name, over) => {
    expect(check({ cases: [caseOf('letting_mandate', over)] })).toEqual(NO_RIGHT);
  });

  it('經紀業的核對失效：沒有刊登權', () => {
    expect(check({ verifiedLicenses: ['management'], cases: [caseOf('letting_mandate')] })).toEqual(NO_RIGHT);
  });

  it('物件沒有通過核對、已封存', () => {
    expect(check({ ownedByOrg: true, propertyVerified: false })).toEqual({ eligible: false, reason: 'property_not_verified' });
    expect(check({ ownedByOrg: true, archived: true })).toEqual({ eligible: false, reason: 'archived' });
  });

  it('已經租出去的租賃單位不得刊登', () => {
    const leased = { eligible: false, reason: 'unit_leased' };
    expect(check({ ownedByOrg: true, cases: [caseOf('lease')] })).toEqual(leased);
    expect(check({ cases: [caseOf('letting_mandate'), caseOf('lease', { hostOrgId: 'owner' })] })).toEqual(leased);
    expect(check({ cases: [caseOf('master_lease'), caseOf('sublease')] })).toEqual(leased);
    expect(check({ ownedByOrg: true, cases: [caseOf('lease', { termEnd: null })] })).toEqual(leased);
  });

  it('租賃或轉租已送簽：不得刊登（ADR-0101 決議 7）', () => {
    expect(check({ ownedByOrg: true, cases: [caseOf('lease', { state: 'signing' })] })).toEqual({ eligible: false, reason: 'unit_leased' });
    expect(check({ cases: [caseOf('master_lease'), caseOf('sublease', { state: 'signing' })] })).toEqual({ eligible: false, reason: 'unit_leased' });
    expect(check({ ownedByOrg: true, cases: [caseOf('lease', { state: 'draft' })] }).eligible).toBe(true);
  });

  it('已出租給包租業者時，屋主不得刊登', () => {
    expect(check({ orgId: 'owner', ownedByOrg: true, cases: [caseOf('master_lease')] })).toEqual({ eligible: false, reason: 'unit_leased' });
  });

  it('同一件包租之下另一邊（整戶或分租單位）的轉租送簽或生效：不得刊登，並說是哪一邊（#1260）', () => {
    const other = (relatedUnit: 'whole_unit' | 'sublet_unit', over: Partial<ListingCaseFacts> = {}) => caseOf('sublease', { caseId: 'sub-2', rentalUnitIds: [], relatedUnit, ...over });
    expect(check({ cases: [caseOf('master_lease'), other('whole_unit', { state: 'signing' })] })).toEqual({ eligible: false, reason: 'unit_leased', blockedBy: 'whole_unit' });
    expect(check({ cases: [caseOf('master_lease'), other('sublet_unit')] })).toEqual({ eligible: false, reason: 'unit_leased', blockedBy: 'sublet_unit' });
    // 這個單位自己已出租時，原因不說另一邊
    expect(check({ cases: [caseOf('master_lease'), caseOf('sublease'), other('sublet_unit')] })).toEqual({ eligible: false, reason: 'unit_leased' });
    // 另一邊的轉租已退租、已過期或還是草稿：不擋
    for (const over of [{ state: 'move_out' as const }, { termEnd: '2026-12-01' }, { state: 'draft' as const }]) {
      expect(check({ cases: [caseOf('master_lease'), other('whole_unit', over)] }).eligible, JSON.stringify(over)).toBe(true);
    }
  });

  it('退租中的單位得重新招租', () => {
    expect(check({ ownedByOrg: true, cases: [caseOf('lease', { state: 'move_out' })] }).eligible).toBe(true);
  });
});
