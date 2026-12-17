import type { BusinessDefinition } from '../types';
import { coOwnerConsent, ENTRUSTMENT_TRANSITIONS } from './shared';

/** 委託租賃：屋主委託經紀業者招租（ADR-0106 決議 1，經紀業條例第 21、22 條）。 */
export const lettingMandate: BusinessDefinition = {
  kind: 'letting_mandate',
  caseName: '委託租賃案件',
  assetTypes: ['property'],
  targets: { cardinality: 'one_unit', exclusiveTerm: true },
  hasBusinessType: false,
  seats: [
    { relation: 'mandator', title: '委託人', step: 'parties' },
    { relation: 'mandatary', title: '受託人', step: 'parties' },
    { relation: 'practitioner', title: '經紀人', step: 'documents' },
  ],
  hostLicense: () => 'brokerage',
  request: 'letting_mandate',
  establishment: [
    { condition: 'property_verified' },
    { condition: 'host_license_verified' },
    { condition: 'signable_broker' },
    { condition: 'request_accepted' },
  ],
  documents: [
    coOwnerConsent('letting_mandate'),
    {
      key: 'letting_mandate.contract',
      documentType: 'contract',
      title: '房屋委託租賃契約書',
      step: 'documents',
      required: true,
      reviewPeriod: true,
    },
  ],
  prerequisites: [],
  transitions: ENTRUSTMENT_TRANSITIONS,
  writeBacks: ['case_history', 'listing_unlisted'],
  openEnded: false,
  listingRight: { license: 'brokerage', requiresDesignatedBroker: true },
  leasesUnit: false,
  ownerSection: 'entrust',
  entrusts: 'letting',
};
