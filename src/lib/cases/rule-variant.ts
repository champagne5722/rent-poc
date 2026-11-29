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
//
// 包租案件、轉租案件與委託管理案件沒有業務類型，這個函式不讀它們的業務類型欄位。
// 包租案件走自管租賃的規則，這個假設待法務確認。

import type { BusinessType } from './transitions';
import type { StatutoryCaseKind } from './case-kind';

export const CASE_RULE_VARIANTS = ['lease_self_managed', 'lease_managed', 'master_lease', 'sublease', 'management'] as const;
export type CaseRuleVariant = (typeof CASE_RULE_VARIANTS)[number];

/** 租賃案件的業務類型：自管或代管。其他三種案件沒有業務類型。 */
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
 * 案件由管理業者經手：有管理人員簽章的點交證明與退還證明，社宅代管旗標適用，退租要等點交證明完成。
 * 租賃代管與轉租案件是。租賃自管與包租案件沿用自管的規則，不是（包租案件的沿用待法務確認）。
 */
export function isManagerOperated(variant: CaseRuleVariant): boolean {
  return variant === 'lease_managed' || variant === 'sublease';
}

/**
 * 點交證明要專任管理人員簽章的案件：業者主辦的租賃代管、包租與轉租案件（租賃住宅市場發展及管理條例
 * 第 32 條第 1 項第 4 款，MIL-138 段二、簽章規則表版本 3）。租賃自管案件由雙方確認，不送簽。
 * 和 `isManagerOperated` 分開：後者還管退還證明與社宅旗標，包租案件在那兩處仍沿用自管的規則。
 */
export function handoverCertificateRequired(variant: CaseRuleVariant): boolean {
  return variant === 'lease_managed' || variant === 'master_lease' || variant === 'sublease';
}
