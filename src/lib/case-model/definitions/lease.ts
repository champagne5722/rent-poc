import type { BusinessDefinition } from '../types';
import { coOwnerConsent, TENANCY_TRANSITIONS } from './shared';

/** 租賃：出租人租給承租人。主辦組織是屋主的組織，代管時是代管業者。 */
export const lease: BusinessDefinition = {
  kind: 'lease',
  caseName: '租賃案件',
  assetTypes: ['property'],
  targets: { cardinality: 'one_unit', exclusiveTerm: false },
  hasBusinessType: true,
  seats: [
    { relation: 'lessor', title: '出租人', step: 'parties' },
    { relation: 'lessee', title: '承租人', step: 'parties' },
    { relation: 'practitioner', title: '租賃住宅管理人員', step: 'documents', appliesWhen: (c) => c.businessType === 'managed' },
    { relation: 'broker', title: '經紀業者', step: 'documents', appliesWhen: (c) => c.brokered },
  ],
  hostLicense: (c) => (c.businessType === 'managed' ? 'management' : null),
  request: null,
  establishment: [
    { condition: 'property_verified' },
    { condition: 'host_license_verified', appliesWhen: (c) => c.businessType === 'managed' },
    { condition: 'signable_manager', appliesWhen: (c) => c.businessType === 'managed' },
  ],
  documents: [
    coOwnerConsent('lease'),
    {
      // 經紀業條例第 22 條第 1 項第 5 款、第 23 條第 2 項、第 24 條第 1 項（ADR-0112 決議 6）
      key: 'lease.property_disclosure',
      documentType: 'property_disclosure',
      title: '不動產說明書',
      step: 'documents',
      required: true,
      appliesWhen: (c) => c.brokered,
      signers: ['real_estate_broker', 'lessor', 'lessee'],
    },
    {
      key: 'lease.contract',
      documentType: 'contract',
      title: '住宅租賃契約書',
      step: 'documents',
      required: true,
      sendAfter: ['lease.property_disclosure'],
      reviewPeriod: true,
    },
  ],
  prerequisites: [
    { link: 'managed_under', caseKind: 'management', appliesWhen: (c) => c.businessType === 'managed' },
    { link: 'brokered_under', caseKind: 'letting_mandate', appliesWhen: (c) => c.brokered },
  ],
  transitions: TENANCY_TRANSITIONS,
  writeBacks: ['case_history', 'movable_condition'],
  openEnded: true,
  listingRight: null,
  leasesUnit: true,
  ownerSection: 'rent',
  entrusts: null,
};
