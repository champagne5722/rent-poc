import { describe, expect, it } from 'vitest';
import { BUSINESS_DEFINITIONS, caseModel, createCaseModel, type BusinessDefinition, type OwnerCaseFacts } from './index';

// 新增一種業務只要加一份定義（ADR-0094 決議 3）。這裡加一種只在測試裡存在的「買賣」，全部推導函式不改就能用。

const SALE: BusinessDefinition = {
  kind: 'sale',
  caseName: '買賣案件',
  assetTypes: ['property', 'movable'],
  targets: { cardinality: 'many_units', exclusiveTerm: false },
  hasBusinessType: false,
  seats: [{ relation: 'owner', title: '出賣人', step: 'parties' }],
  hostLicense: () => null,
  request: null,
  establishment: [{ condition: 'property_verified' }],
  documents: [
    { key: 'sale.tax_clearance', documentType: 'property_disclosure', title: '完稅證明', step: 'documents', required: true },
    { key: 'sale.contract', documentType: 'contract', title: '買賣契約書', step: 'documents', required: true, sendAfter: ['sale.tax_clearance'] },
  ],
  prerequisites: [{ link: 'brokered_under', caseKind: 'letting_mandate' }],
  transitions: { draft: ['signing', 'aborted'], signing: ['active', 'draft'], active: ['closed'] },
  openEnded: true,
  listingRight: null,
  leasesUnit: false,
  writeBacks: [],
  ownerSection: 'entrust',
  entrusts: null,
};
const extended = createCaseModel({ ...BUSINESS_DEFINITIONS, sale: SALE });
const NOW = new Date('2026-12-17T10:00:00+08:00');
const CASE: OwnerCaseFacts = {
  caseId: 'X', caseKind: 'sale', state: 'signing', rentalUnitIds: ['U1'], hostOrgName: '陳太太', termStart: null, termEnd: null,
  conditions: { businessType: null, brokered: false, coOwned: false }, targetCount: 1, filledSeats: ['owner'], authorityConfirmed: true,
  prerequisites: [{ link: 'brokered_under', effective: true }],
  documents: [
    { requirementKey: 'sale.tax_clearance', completionMethod: 'online', subject: { state: 'signing', contentReady: true, deliveredOn: null } },
    { requirementKey: 'sale.contract', completionMethod: 'online', subject: { state: 'draft', contentReady: true, deliveredOn: null } },
  ],
};

describe('加一份定義就多一種業務', () => {
  it('標的、狀態與轉移', () => {
    expect(extended.checkTargets('sale', [{ assetType: 'movable', movableId: 'M1' }])).toBeNull();
    expect(extended.statesOf('sale')).toEqual(['draft', 'signing', 'active', 'closed', 'aborted']);
  });

  it('文件項目、被擋住、生效與骨幹步驟', () => {
    expect(extended.deriveDocumentItems(CASE, NOW).map((i) => [i.title, i.status])).toEqual([['完稅證明', 'signing'], ['買賣契約書', 'blocked']]);
    expect(extended.deriveBlockers({ ...CASE, prerequisites: [] })).toHaveLength(1);
    expect(extended.checkActivation(CASE)).toEqual({ canActivate: false, outstanding: ['sale.tax_clearance', 'sale.contract'] });
    expect(extended.deriveSpineStep({ ...CASE, state: 'draft', filledSeats: [] })).toBe('parties');
  });

  it('屋主的清單與刊登資格', () => {
    const view = extended.deriveOwnerUnitView({ rentalUnitId: 'U1', cases: [CASE], subleases: [] }, NOW);
    expect(view.entrust.cases.map((c) => c.caseName)).toEqual(['買賣案件']);
    expect(view.rentalMode).toBeNull();
    const listing = { orgId: 'owner', rentalUnitId: 'U1', propertyVerified: true, archived: false, ownedByOrg: true, verifiedLicenses: [], cases: [{ caseId: 'X', caseKind: 'sale', state: 'active' as const, termEnd: null, hostOrgId: 'owner', rentalUnitIds: ['U1'] }] };
    expect(extended.deriveListingEligibility(listing, NOW).eligible).toBe(true);
  });

  it('正式的業務清單沒有多出這一種', () => {
    expect(() => caseModel.definitionOf('sale')).toThrow(RangeError);
  });
});
