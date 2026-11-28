// 申請種類與案件種類對應的共用案例（MIL-239）。TypeScript 的 requestMayLinkCase（link.test.ts）與
// 資料庫的 registry.request_case_link_allowed（src/lib/pg/request-case-link.test.ts）跑同一份。
// 只給測試用。
import type { StatutoryCaseKind } from '../cases/case-kind';
import type { CaseUnitRelation } from './link';
import type { MandateRequestKind } from './status';

export interface LinkCase {
  name: string;
  requestKind: MandateRequestKind;
  caseKind: StatutoryCaseKind;
  businessType: 'self_managed' | 'managed' | null;
  unitRelation: CaseUnitRelation;
  expected: boolean;
}

const c = (
  requestKind: MandateRequestKind,
  caseKind: StatutoryCaseKind,
  businessType: LinkCase['businessType'],
  unitRelation: CaseUnitRelation,
  expected: boolean,
  name: string,
): LinkCase => ({ name, requestKind, caseKind, businessType, unitRelation, expected });

export const LINK_CASES: readonly LinkCase[] = [
  // 委託管理申請
  c('management', 'management', null, 'request_unit', true, '委託管理申請連委託管理案件（申請含的單位）：能連'),
  c('management', 'management', null, 'sublet_unit', false, '委託管理申請連委託管理案件（業者建的分租單位）：不能連'),
  c('management', 'lease', 'managed', 'request_unit', true, '委託管理申請連代管租賃案件（申請含的單位）：能連'),
  c('management', 'lease', 'managed', 'sublet_unit', true, '委託管理申請連代管租賃案件（業者建的分租單位）：能連'),
  c('management', 'lease', 'self_managed', 'request_unit', false, '委託管理申請連自管租賃案件：不能連'),
  c('management', 'lease', 'self_managed', 'sublet_unit', false, '委託管理申請連自管租賃案件（分租單位）：不能連'),
  c('management', 'master_lease', null, 'request_unit', false, '委託管理申請連包租案件：不能連'),
  c('management', 'master_lease', null, 'sublet_unit', false, '委託管理申請連包租案件（分租單位）：不能連'),
  c('management', 'sublease', null, 'request_unit', false, '委託管理申請連轉租案件：不能連'),
  c('management', 'sublease', null, 'sublet_unit', false, '委託管理申請連轉租案件（分租單位）：不能連'),
  // 住宅包租申請
  c('master_lease', 'master_lease', null, 'request_unit', true, '住宅包租申請連包租案件（申請含的單位）：能連'),
  c('master_lease', 'master_lease', null, 'sublet_unit', false, '住宅包租申請連包租案件（業者建的分租單位）：不能連'),
  c('master_lease', 'sublease', null, 'request_unit', true, '住宅包租申請連轉租案件（申請含的單位）：能連'),
  c('master_lease', 'sublease', null, 'sublet_unit', true, '住宅包租申請連轉租案件（業者建的分租單位）：能連'),
  c('master_lease', 'management', null, 'request_unit', false, '住宅包租申請連委託管理案件：不能連'),
  c('master_lease', 'management', null, 'sublet_unit', false, '住宅包租申請連委託管理案件（分租單位）：不能連'),
  c('master_lease', 'lease', 'managed', 'request_unit', false, '住宅包租申請連代管租賃案件：不能連'),
  c('master_lease', 'lease', 'managed', 'sublet_unit', false, '住宅包租申請連代管租賃案件（分租單位）：不能連'),
  c('master_lease', 'lease', 'self_managed', 'request_unit', false, '住宅包租申請連自管租賃案件：不能連'),
  c('master_lease', 'lease', 'self_managed', 'sublet_unit', false, '住宅包租申請連自管租賃案件（分租單位）：不能連'),
];
