// 由合約的類型與欄位快照組出分流事實（ADR-0021 決議 1）。純函式，沒有 I/O。
//
// 規則表看案件種類（ADR-0030，MIL-197）。合約的欄位快照 `fields.routing` 存案件種類與是否有經紀業者居間（MIL-203）。
// 2026-11-28 以前建立的合約存舊形狀，由轉接檔 `legacy-routing-snapshot.ts` 換成新形狀，這裡不認得舊欄位。
// 案件的 `case_kind` 與快照在建立時一起寫入，所以案件與合約的案件種類一致。

import { STATUTORY_CASE_KINDS } from '../cases/case-kind';
import { BUSINESS_TYPES } from '../cases/transitions';
import { BUSINESS_TYPE_LABELS, type ContractType } from '../labels';
import { statusPresentation } from '../status-presentation';
import type { ContractRoutingConditions } from '../types';
import { convertLegacyRouting, isLegacyRoutingSnapshot } from './legacy-routing-snapshot';
import type { CaseRoutingBasis, RoutingFacts } from './types';

/**
 * 失敗有兩種：
 * - `invalid_shape`：快照的形狀不對。存草稿時擋下。
 * - `undefined_combination`：快照的欄位互相矛盾，換不成任何案件種類，例如「代管且承租人是包租業者」。
 *   草稿可以先存，送簽與畫面的簽署序列會擋下。
 */
export type RoutingFactsResult =
  | { ok: true; facts: RoutingFacts }
  | { ok: false; code: 'invalid_shape' | 'undefined_combination'; reason: string };

/**
 * 分流事實對應的合約類型，用來取當事人的法定稱謂（MIL-232）。
 * 租賃與委託管理文件的案件種類與合約類型同名。E 線的點交、結算與退還證明沒有自己的合約類型，
 * 當事人是屋主與承租人，取租賃的稱謂。
 */
export function contractTypeOfFacts(facts: RoutingFacts): ContractType {
  return facts.documentType === 'lease' || facts.documentType === 'management' ? facts.caseKind : 'lease';
}

/** 沒有分流條件的合約（含 MIL-66 之前建立的）視為自管租賃合約。 */
export const DEFAULT_ROUTING: ContractRoutingConditions = {
  caseKind: 'lease',
  businessType: 'self_managed',
  brokerMediated: false,
};

function isRoutingConditions(value: unknown): value is ContractRoutingConditions {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  if (typeof v.brokerMediated !== 'boolean') return false;
  if (typeof v.caseKind !== 'string' || !(STATUTORY_CASE_KINDS as readonly string[]).includes(v.caseKind)) return false;
  // 只有租賃案件有業務類型
  if (v.caseKind === 'lease') return typeof v.businessType === 'string' && (BUSINESS_TYPES as readonly string[]).includes(v.businessType);
  return v.businessType === undefined;
}

/** 擋下畫面與送簽時給使用者看的條件說明：案件種類、租賃案件的業務類型、是否有經紀業者居間。 */
export function describeRoutingConditions(c: ContractRoutingConditions): string {
  const parts = [c.caseKind === 'lease' ? BUSINESS_TYPE_LABELS[c.businessType] : statusPresentation('caseKind', c.caseKind).label];
  if (c.brokerMediated) parts.push('有經紀業者居間');
  return parts.join('、');
}

/**
 * 快照換成案件部分。欄位互相矛盾回 null。
 * - 委託管理合約：快照的案件種類只能是委託管理案件（ADR-0018 決議 5）。
 * - 租賃合約：快照的案件種類不能是委託管理案件。
 * - 包租合約與轉租合約（MIL-199）：案件種類由合約類型決定，快照只提供「是否有經紀業者居間」。
 */
function caseBasisOf(contractType: ContractType, routing: ContractRoutingConditions | undefined): CaseRoutingBasis | null {
  if (contractType === 'management') {
    return routing === undefined || routing.caseKind === 'management' ? { caseKind: 'management' } : null;
  }
  if (contractType === 'master_lease' || contractType === 'sublease') return { caseKind: contractType };
  const current = routing ?? DEFAULT_ROUTING;
  if (current.caseKind === 'lease') return { caseKind: 'lease', businessType: current.businessType };
  if (current.caseKind === 'master_lease' || current.caseKind === 'sublease') return { caseKind: current.caseKind };
  return null;
}

/**
 * @param stored `fields.routing` 的原始值。undefined 代表沒有填，其他值形狀不對時回報錯誤，不退回預設值。
 * 新形狀直接用，舊形狀經轉接檔換成新形狀。
 * 委託管理合約沒有分流條件時是委託管理案件（委託管理合約只存在於代管，ADR-0018 決議 5）。
 */
export function routingFactsOf(contractType: ContractType, stored: unknown): RoutingFactsResult {
  let routing: ContractRoutingConditions | undefined;
  if (stored === undefined) {
    routing = undefined;
  } else if (isRoutingConditions(stored)) {
    routing = stored;
  } else if (isLegacyRoutingSnapshot(stored)) {
    const converted = convertLegacyRouting(contractType, stored);
    if (!converted.ok) return undefinedCombination(converted.description);
    routing = converted.routing;
  } else {
    return { ok: false, code: 'invalid_shape', reason: '合約上的分流條件格式不正確' };
  }
  const basis = caseBasisOf(contractType, routing);
  if (!basis) {
    const conditions = contractType === 'management' ? `委託管理合約、${describeRoutingConditions(routing!)}` : describeRoutingConditions(routing!);
    return undefinedCombination(conditions);
  }
  if (contractType === 'management') return { ok: true, facts: { documentType: 'management', ...basis } };
  return { ok: true, facts: { documentType: 'lease', brokerMediated: (routing ?? DEFAULT_ROUTING).brokerMediated, ...basis } };
}

function undefinedCombination(conditions: string): RoutingFactsResult {
  return { ok: false, code: 'undefined_combination', reason: `規則表沒有定義「${conditions}」這個組合` };
}
