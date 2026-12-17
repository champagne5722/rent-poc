// 帳務、押金與權限規則的分類（ADR-0030 決議 2、3）。純函式，沒有 I/O。
//
// 規則看案件種類，租賃案件再看業務類型（自管、代管）：
//
//   案件種類        規則分類
//   租賃案件自管    lease_self_managed
//   租賃案件代管    lease_managed
//   包租案件        master_lease
//   轉租案件        sublease
//   委託管理案件    management
//   委託租賃案件    letting_mandate
//
// 包租案件、轉租案件與委託管理案件沒有業務類型，這個函式不讀它們的業務類型欄位。
// 包租案件走自管租賃的規則，這個假設待法務確認。

import type { BusinessType } from './transitions';
import type { StatutoryCaseKind } from './case-kind';

export const CASE_RULE_VARIANTS = ['lease_self_managed', 'lease_managed', 'master_lease', 'sublease', 'management', 'letting_mandate'] as const;
export type CaseRuleVariant = (typeof CASE_RULE_VARIANTS)[number];

/** 租賃案件的業務類型：自管或代管。其他案件種類沒有業務類型。 */
export type LeaseBusinessType = BusinessType;

/** 判斷規則分類需要的案件事實。 */
export interface CaseRuleFacts {
  caseKind: StatutoryCaseKind;
  /** 只有租賃案件需要。其他案件種類忽略這個欄位。 */
  businessType: BusinessType | null;
}

/**
 * 由案件種類（租賃案件再加業務類型）推出規則分類。
 * 租賃案件沒有業務類型時丟 RangeError：資料不一致時不猜，也不放行。
 */
export function caseRuleVariantOf(facts: CaseRuleFacts): CaseRuleVariant {
  switch (facts.caseKind) {
    case 'management':
      return 'management';
    case 'letting_mandate':
      return 'letting_mandate';
    case 'master_lease':
      return 'master_lease';
    case 'sublease':
      return 'sublease';
    case 'lease':
      if (facts.businessType === 'self_managed') return 'lease_self_managed';
      if (facts.businessType === 'managed') return 'lease_managed';
      throw new RangeError(`租賃案件的業務類型必須是自管或代管：${String(facts.businessType)}`);
    default:
      throw new RangeError(`不認得的案件種類：${String(facts.caseKind)}`);
  }
}

/**
 * 案件由管理業者經手：有管理人員簽章的點交證明與退還證明，社宅代管旗標適用。
 * 租賃代管與轉租案件是。租賃自管與包租案件沿用自管的規則，不是（包租案件的沿用待法務確認）。
 * 退租點交確認後要不要等點交證明，另看 moveOutAwaitsCertificate（tenancy-records/settling.ts），包租案件也要等。
 */
export function isManagerOperated(variant: CaseRuleVariant): boolean {
  return variant === 'lease_managed' || variant === 'sublease';
}
