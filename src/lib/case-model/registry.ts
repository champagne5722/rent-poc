// 讀業務定義的基本操作。推導函式只經這裡取得規則，不直接判斷是哪一種業務。

import type { BusinessDefinition, CaseConditions, CaseRequirements, CaseState, CaseTarget, TargetIssue } from './types';
import { CASE_STATES } from './types';

export type BusinessDefinitions = Readonly<Record<string, BusinessDefinition>>;

export function definitionOf(definitions: BusinessDefinitions, kind: string): BusinessDefinition {
  if (!Object.hasOwn(definitions, kind)) throw new RangeError(`沒有這種業務的定義：${kind}`);
  return definitions[kind]!;
}

/** 依案件條件算出適用的文件項目、前提、席位與成立條件。條件和業務矛盾時丟 RangeError，不猜。 */
export function requirementsOf(def: BusinessDefinition, conditions: CaseConditions): CaseRequirements {
  if (def.hasBusinessType !== (conditions.businessType !== null)) {
    throw new RangeError(`${def.caseName}的經營方式不正確：${conditions.businessType ?? '沒有值'}`);
  }
  const applies = (rule: { appliesWhen?: (c: CaseConditions) => boolean }) => rule.appliesWhen?.(conditions) ?? true;
  return {
    hostLicense: def.hostLicense(conditions),
    request: def.request,
    establishment: def.establishment.filter(applies).map((e) => e.condition),
    seats: def.seats.filter(applies),
    documents: def.documents.filter(applies),
    prerequisites: def.prerequisites.filter(applies),
  };
}

export function canTransition(def: BusinessDefinition, from: CaseState, to: CaseState): boolean {
  return def.transitions[from]?.includes(to) ?? false;
}

/** 這種業務用得到的狀態，順序同 CASE_STATES。資料庫的 (case_kind, state) CHECK 用同一份。 */
export function statesOf(def: BusinessDefinition): CaseState[] {
  const used = new Set([...Object.keys(def.transitions), ...Object.values(def.transitions).flat()]);
  return CASE_STATES.filter((s) => used.has(s));
}

export function checkTargets(def: BusinessDefinition, targets: readonly CaseTarget[]): TargetIssue | null {
  if (targets.length === 0) return 'no_target';
  if (targets.some((t) => !def.assetTypes.includes(t.assetType))) return 'asset_type_not_allowed';
  if (def.targets.cardinality === 'one_unit' && targets.length > 1) return 'too_many_targets';
  if (def.targets.cardinality === 'units_of_one_property') {
    const properties = new Set(targets.map((t) => (t.assetType === 'property' ? t.propertyId : null)));
    if (properties.size > 1) return 'different_properties';
  }
  return null;
}
