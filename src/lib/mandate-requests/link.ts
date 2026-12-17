// 申請與案件的連結規則（MIL-239，ADR-0029、ADR-0030）。純函式，沒有 I/O。
// 資料庫側的對應是 migration 0085_request_grants_and_cases 的 registry.request_case_link_allowed（寫入守門與函式共用）。
// 兩邊跑同一份案例表（link-cases.ts）。
//
// 規則（主控 2026-11-29 的決定）：申請的種類與案件的種類必須對應。
//   委託管理申請（management）：
//     委託管理案件，在申請含的租賃單位上。
//     租賃案件的代管（business_type = managed），在受託的租賃單位上。受託的單位有兩種：申請含的單位，與業者因為這份申請建的分租單位。
//   住宅包租申請（master_lease）：
//     包租案件，在申請含的租賃單位上。
//     轉租案件，在包租的租賃單位上。包租的單位有兩種：申請含的單位，與業者因為這份申請建的分租單位。
//   委託租賃申請（letting_mandate）：只連委託租賃案件，單位是申請含的。
// 其他組合一律不能連：自管租賃案件不連任何申請，委託管理申請不能連包租案件與轉租案件，住宅包租申請不能連委託管理案件與租賃案件。

import type { StatutoryCaseKind } from '../cases/case-kind';
import type { MandateRequestKind } from './status';

/** 案件的租賃單位與申請的關係。 */
export type CaseUnitRelation = 'request_unit' | 'sublet_unit';

export const CASE_UNIT_RELATIONS: readonly CaseUnitRelation[] = ['request_unit', 'sublet_unit'];

/** 連結判定看的案件事實：案件種類與業務類型（只有租賃案件有）。 */
export interface LinkCaseFacts {
  caseKind: StatutoryCaseKind;
  businessType: 'self_managed' | 'managed' | null;
}

/**
 * 申請的主要案件種類：這個種類的案件決定已完成的申請是否仍讓業者看得到物件。
 * 委託管理申請看委託管理案件，住宅包租申請看包租案件。其下的租賃案件與轉租案件不影響申請的有效。
 * 值與申請種類相同，是因為申請的種類名稱沿用了案件種類的名稱。
 */
export const PRIMARY_CASE_KIND_OF: Readonly<Record<MandateRequestKind, StatutoryCaseKind>> = {
  management: 'management',
  master_lease: 'master_lease',
  letting_mandate: 'letting_mandate',
};

/** 這種種類的申請，能不能連到這種案件。unitRelation 是案件的租賃單位與申請的關係。 */
export function requestMayLinkCase(requestKind: MandateRequestKind, facts: LinkCaseFacts, unitRelation: CaseUnitRelation): boolean {
  const { caseKind, businessType } = facts;
  switch (requestKind) {
    case 'management':
      if (caseKind === 'management') return businessType === null && unitRelation === 'request_unit';
      return caseKind === 'lease' && businessType === 'managed';
    case 'master_lease':
      if (caseKind === 'master_lease') return businessType === null && unitRelation === 'request_unit';
      return caseKind === 'sublease' && businessType === null;
    case 'letting_mandate':
      return caseKind === 'letting_mandate' && businessType === null && unitRelation === 'request_unit';
  }
}

/** 申請連到這個案件時，案件是不是申請的主要案件。 */
export function isPrimaryCase(requestKind: MandateRequestKind, caseKind: StatutoryCaseKind): boolean {
  return PRIMARY_CASE_KIND_OF[requestKind] === caseKind;
}
