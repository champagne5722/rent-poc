import type { BusinessDefinition } from '../types';
import { TENANCY_TRANSITIONS } from './shared';

/** 轉租：包租業者租給承租人。屋主不是當事人，只看得到有限的資料（ADR-0112 決議 8）。 */
export const sublease: BusinessDefinition = {
  kind: 'sublease',
  caseName: '轉租案件',
  assetTypes: ['property'],
  targets: { cardinality: 'one_unit', exclusiveTerm: false },
  hasBusinessType: false,
  seats: [
    { relation: 'lessor', title: '包租業', step: 'parties' },
    { relation: 'lessee', title: '承租人', step: 'parties' },
    { relation: 'practitioner', title: '租賃住宅管理人員', step: 'documents' },
  ],
  hostLicense: () => 'master_lease',
  request: null,
  establishment: [
    { condition: 'property_verified' },
    { condition: 'host_license_verified' },
    { condition: 'signable_manager' },
  ],
  documents: [
    {
      key: 'sublease.contract',
      documentType: 'contract',
      title: '住宅轉租契約書',
      step: 'documents',
      required: true,
      reviewPeriod: true,
      enclosedCopies: ['master_lease.sublease_consent'],
    },
    // 條例第 29 條第 3 項（ADR-0112 決議 7）。平台寄出後完成，出租人不同意電子方式時由業者記錄紙本通知
    { key: 'sublease.lessor_notice', documentType: 'lessor_notice', title: '通知出租人', step: 'ongoing', required: false },
  ],
  prerequisites: [{ link: 'sublet_under', caseKind: 'master_lease' }],
  transitions: TENANCY_TRANSITIONS,
  writeBacks: ['case_history', 'movable_condition'],
  openEnded: true,
  listingRight: null,
  leasesUnit: true,
  ownerSection: null,
  entrusts: null,
};
