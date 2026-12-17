import type { BusinessDefinition } from '../types';
import { coOwnerConsent, TENANCY_TRANSITIONS } from './shared';

/** 包租：屋主把租賃單位出租給包租業者，並同意轉租（條例第 29 條）。一個物件一件（ADR-0104 決議 3）。 */
export const masterLease: BusinessDefinition = {
  kind: 'master_lease',
  caseName: '包租案件',
  assetTypes: ['property'],
  targets: { cardinality: 'units_of_one_property', exclusiveTerm: true },
  hasBusinessType: false,
  seats: [
    { relation: 'lessor', title: '出租人', step: 'parties' },
    { relation: 'lessee', title: '包租業', step: 'parties' },
    { relation: 'practitioner', title: '租賃住宅管理人員', step: 'documents' },
  ],
  hostLicense: () => 'master_lease',
  request: 'master_lease',
  establishment: [
    { condition: 'property_verified' },
    { condition: 'host_license_verified' },
    { condition: 'signable_manager' },
    { condition: 'request_accepted' },
  ],
  documents: [
    coOwnerConsent('master_lease'),
    { key: 'master_lease.contract', documentType: 'contract', title: '住宅包租契約書', step: 'documents', required: true },
    {
      // 範本附件二。獨立簽署，轉租時交給次承租人才不會洩漏包租的租金（ADR-0112 決議 5）
      key: 'master_lease.sublease_consent',
      documentType: 'sublease_consent',
      title: '出租人同意轉租範圍、租賃期間及終止租約事由確認書',
      step: 'documents',
      required: true,
      signers: ['lessor'],
    },
  ],
  prerequisites: [],
  transitions: TENANCY_TRANSITIONS,
  writeBacks: ['case_history', 'movable_condition', 'sublease_authority_lapsed', 'listing_unlisted'],
  openEnded: false,
  listingRight: { license: 'master_lease', requiresDesignatedBroker: false },
  leasesUnit: true,
  ownerSection: 'entrust',
  entrusts: 'master_lease',
};
