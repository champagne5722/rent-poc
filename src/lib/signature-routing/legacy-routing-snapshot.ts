// 舊合約快照的轉接檔（MIL-203，ADR-0006 合約不可變，ADR-0030 決議 3）。
//
// 2026-11-28 以前建立的合約，`fields.routing` 存的是舊形狀：業務類型（含轉租的舊值 `master_lease`）
// 與「承租人是否為包租業者」。新建立的合約改存案件種類（見 `ContractRoutingConditions`）。
// 合約不可變，所以舊快照不改寫。讀取端只在這個檔認得舊形狀，把它換成新形狀，其他程式只看新形狀。
//
// 這個檔是 src 裡唯一認得舊快照欄位名 `lesseeIsMasterLessor` 的非測試檔。
// 守門測試 `legacy-routing-snapshot.guard.test.ts` 會擋下別處出現這個欄位名。
//
// 舊形狀換成新形狀的規則與 migration 0077 的回填相同：
//   舊業務類型 master_lease                      轉租案件
//   舊業務類型 self_managed，承租人是包租業者   包租案件
//   其餘的自管與代管                             租賃案件

import type { StatutoryCaseKind } from '../cases/case-kind';
import type { CaseKind } from '../cases/transitions';
import type { ContractType } from '../labels';
import type { ContractRoutingConditions } from '../types';

/** 舊快照的業務類型。`master_lease` 是舊值，指轉租（ADR-0030 決議 2）。 */
type LegacyBusinessType = 'self_managed' | 'managed' | 'master_lease';

const LEGACY_BUSINESS_TYPE_LABELS: Record<LegacyBusinessType, string> = {
  self_managed: '自管',
  managed: '代管',
  master_lease: '轉租',
};

/** 舊的 `fields.routing` 形狀。 */
export interface LegacyRoutingSnapshot {
  businessType: LegacyBusinessType;
  lesseeIsMasterLessor: boolean;
  brokerMediated: boolean;
}

export function isLegacyRoutingSnapshot(value: unknown): value is LegacyRoutingSnapshot {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.businessType === 'string' &&
    (Object.keys(LEGACY_BUSINESS_TYPE_LABELS) as string[]).includes(v.businessType) &&
    typeof v.lesseeIsMasterLessor === 'boolean' &&
    typeof v.brokerMediated === 'boolean'
  );
}

/**
 * 由舊欄位推出案件種類，也就是 ADR-0030 決議 2 的對照表。migration 0077 的回填使用同一組規則，
 * 兩者由 case-kind-migration.test.ts 對照。
 *
 * @param lesseeIsMasterLessor 承租人是不是包租業者，來源是合約快照的舊欄位。只有自管租賃案件會用到。
 */
export function legacyCaseKindOf(input: {
  kind: CaseKind;
  businessType: LegacyBusinessType | null;
  lesseeIsMasterLessor: boolean;
}): StatutoryCaseKind {
  if (input.kind === 'management') return 'management';
  switch (input.businessType) {
    case 'master_lease':
      return 'sublease';
    case 'self_managed':
      return input.lesseeIsMasterLessor ? 'master_lease' : 'lease';
    case 'managed':
      return 'lease';
    case null:
      throw new Error('租賃案件必須有業務類型');
  }
}

/** 舊快照的條件說明，給「規則表沒有定義這個組合」的訊息用。 */
function describeLegacy(legacy: LegacyRoutingSnapshot, contractType: ContractType): string {
  if (contractType === 'management') return `委託管理合約、${LEGACY_BUSINESS_TYPE_LABELS[legacy.businessType]}`;
  const parts = [LEGACY_BUSINESS_TYPE_LABELS[legacy.businessType]];
  if (legacy.lesseeIsMasterLessor) parts.push('承租人是包租業者');
  if (legacy.brokerMediated) parts.push('有經紀業者居間');
  return parts.join('、');
}

export type LegacyRoutingConversion =
  | { ok: true; routing: ContractRoutingConditions }
  | { ok: false; description: string };

/**
 * 舊快照換成新形狀。欄位互相矛盾、換不成任何案件種類時回 `ok: false`，附舊形狀的說明。
 * - 委託管理合約：舊業務類型只能是代管（ADR-0018 決議 5）。
 * - 包租合約與轉租合約（MIL-199）：案件種類由合約類型決定，舊欄位不看。
 * - 租賃合約：承租人是包租業者只能搭自管（包租案件）。轉租與代管不能搭承租人是包租業者。
 */
export function convertLegacyRouting(contractType: ContractType, legacy: LegacyRoutingSnapshot): LegacyRoutingConversion {
  const { brokerMediated } = legacy;
  if (contractType === 'management') {
    return legacy.businessType === 'managed'
      ? { ok: true, routing: { caseKind: 'management', brokerMediated } }
      : { ok: false, description: describeLegacy(legacy, contractType) };
  }
  if (contractType === 'master_lease' || contractType === 'sublease') {
    return { ok: true, routing: { caseKind: contractType, brokerMediated } };
  }
  if (legacy.lesseeIsMasterLessor && legacy.businessType !== 'self_managed') {
    return { ok: false, description: describeLegacy(legacy, contractType) };
  }
  const caseKind = legacyCaseKindOf({ kind: 'lease', businessType: legacy.businessType, lesseeIsMasterLessor: legacy.lesseeIsMasterLessor });
  if (caseKind === 'lease') {
    return { ok: true, routing: { caseKind, businessType: legacy.businessType === 'managed' ? 'managed' : 'self_managed', brokerMediated } };
  }
  if (caseKind === 'master_lease' || caseKind === 'sublease') return { ok: true, routing: { caseKind, brokerMediated } };
  return { ok: false, description: describeLegacy(legacy, contractType) };
}

/**
 * 讀合約時把舊快照換成新形狀，其他程式與畫面只看新形狀。資料庫的列不改。
 * 新形狀、沒有快照與換不成新形狀的舊快照原樣回傳（換不成的由 `routingFactsOf` 回報「規則表沒有定義」）。
 */
export function withCurrentRouting<F extends { routing?: unknown }>(contractType: ContractType, fields: F): F {
  if (!isLegacyRoutingSnapshot(fields.routing)) return fields;
  const converted = convertLegacyRouting(contractType, fields.routing);
  return converted.ok ? { ...fields, routing: converted.routing } : fields;
}

/**
 * 分流條件（新形狀或舊形狀）說的是不是包租案件。給還沒有案件的舊合約遷移成案件時用。
 * 沒有分流條件視為否。
 */
export function routingIsMasterLease(routing: unknown): boolean {
  if (typeof routing !== 'object' || routing === null) return false;
  const r = routing as { lesseeIsMasterLessor?: unknown; caseKind?: unknown };
  return r.lesseeIsMasterLessor === true || r.caseKind === 'master_lease';
}
