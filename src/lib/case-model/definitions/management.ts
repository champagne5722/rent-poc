import type { BusinessDefinition } from '../types';
import { coOwnerConsent, ENTRUSTMENT_TRANSITIONS } from './shared';

/** 委託管理：屋主委託代管業者管理租賃單位（條例第 28 條）。 */
export const management: BusinessDefinition = {
  kind: 'management',
  caseName: '委託管理案件',
  assetTypes: ['property'],
  targets: { cardinality: 'many_units', exclusiveTerm: true },
  hasBusinessType: false,
  seats: [
    { relation: 'mandator', title: '委託人', step: 'parties' },
    { relation: 'mandatary', title: '受託人', step: 'parties' },
    { relation: 'practitioner', title: '租賃住宅管理人員', step: 'documents' },
  ],
  hostLicense: () => 'management',
  request: 'management',
  establishment: [
    { condition: 'property_verified' },
    { condition: 'host_license_verified' },
    { condition: 'signable_manager' },
    { condition: 'request_accepted' },
  ],
  documents: [
    coOwnerConsent('management'),
    {
      key: 'management.contract',
      documentType: 'contract',
      title: '租賃住宅委託管理契約書',
      step: 'documents',
      required: true,
      reviewPeriod: true,
    },
  ],
  prerequisites: [],
  transitions: ENTRUSTMENT_TRANSITIONS,
  writeBacks: ['case_history'],
  openEnded: true,
  listingRight: null,
  leasesUnit: false,
  ownerSection: 'entrust',
  entrusts: 'management',
};
