// 範本登錄（MIL-73、ADR-0005）：平台提供的範本依合約類型查詢，法務審閱旗標也在這裡。
// 只有純資料與純函式，沒有 fs，client 端的 wizard 也能引用。
//
// 新增合約類型的範本時，只在 TEMPLATES 與 OPTIONAL_CLAUSE_LIBRARIES 加一列。
// 範本與選用條款的版本、快照與升版機制仍在 clause-library.ts，這裡不重寫。

import {
  DEFAULT_TEMPLATE,
  DEFAULT_TEMPLATE_V2,
  DEFAULT_TEMPLATE_V3,
  DEFAULT_TEMPLATE_V4,
  DEFAULT_TEMPLATE_V5,
  DEFAULT_TEMPLATE_V6,
  LETTING_MANDATE_TEMPLATE,
  MANAGEMENT_TEMPLATE,
  MANAGEMENT_TEMPLATE_V1,
  MANAGEMENT_TEMPLATE_V2,
  MANAGEMENT_TEMPLATE_V3,
  MANAGEMENT_TEMPLATE_V4,
  MANAGEMENT_TEMPLATE_V5,
  MASTER_LEASE_TEMPLATE,
  MASTER_LEASE_TEMPLATE_V1,
  MASTER_LEASE_TEMPLATE_V2,
  MASTER_LEASE_TEMPLATE_V3,
  MASTER_LEASE_TEMPLATE_V4,
  OPTIONAL_CLAUSES_V7,
  SUBLEASE_TEMPLATE,
  SUBLEASE_TEMPLATE_V1,
  SUBLEASE_TEMPLATE_V2,
} from './clause-library';
import type { ContractType } from './labels';
import type { ContractTemplate, OptionalClause, TemplateBinding } from './types';

/** 各合約類型的範本，版本由舊到新。 */
export type TemplateRegistry = Readonly<Record<ContractType, readonly ContractTemplate[]>>;

/** 各合約類型提供的範本。 */
export const TEMPLATES: TemplateRegistry = {
  lease: [DEFAULT_TEMPLATE_V2, DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V4, DEFAULT_TEMPLATE_V5, DEFAULT_TEMPLATE_V6, DEFAULT_TEMPLATE],
  management: [MANAGEMENT_TEMPLATE_V1, MANAGEMENT_TEMPLATE_V2, MANAGEMENT_TEMPLATE_V3, MANAGEMENT_TEMPLATE_V4, MANAGEMENT_TEMPLATE_V5, MANAGEMENT_TEMPLATE],
  master_lease: [MASTER_LEASE_TEMPLATE_V1, MASTER_LEASE_TEMPLATE_V2, MASTER_LEASE_TEMPLATE_V3, MASTER_LEASE_TEMPLATE_V4, MASTER_LEASE_TEMPLATE],
  sublease: [SUBLEASE_TEMPLATE_V1, SUBLEASE_TEMPLATE_V2, SUBLEASE_TEMPLATE],
  letting_mandate: [LETTING_MANDATE_TEMPLATE],
};

/** 各合約類型現在提供的選用條款庫。委託管理、包租與轉租合約沒有選用條款。租賃合約範本 v7 起不提供和公告衝突的兩條（#1335）。 */
export const OPTIONAL_CLAUSE_LIBRARIES: Readonly<Record<ContractType, readonly OptionalClause[]>> = {
  lease: OPTIONAL_CLAUSES_V7,
  management: [],
  master_lease: [],
  sublease: [],
  letting_mandate: [],
};

export function templatesFor(
  contractType: ContractType,
  registry: TemplateRegistry = TEMPLATES,
): readonly ContractTemplate[] {
  return registry[contractType];
}

/** 建約時綁定的範本：該類型最新的版本。沒有範本回 null。 */
export function currentTemplate(
  contractType: ContractType,
  registry: TemplateRegistry = TEMPLATES,
): ContractTemplate | null {
  return templatesFor(contractType, registry).at(-1) ?? null;
}

export function optionalClausesFor(contractType: ContractType): readonly OptionalClause[] {
  return OPTIONAL_CLAUSE_LIBRARIES[contractType];
}

/**
 * 合約綁的那個範本版本。依 templateId 與 templateVersion 在登錄查，查不到回 null：
 * 早期沒綁版本的草稿、已不在登錄的舊版，或綁了別的合約類型的範本。
 */
export function boundTemplateOf(
  contractType: ContractType,
  binding: TemplateBinding,
  registry: TemplateRegistry = TEMPLATES,
): ContractTemplate | null {
  if (binding.templateId === undefined || binding.templateVersion === undefined) return null;
  return (
    templatesFor(contractType, registry).find(
      (t) => t.id === binding.templateId && t.version === binding.templateVersion,
    ) ?? null
  );
}

/** 合約綁的範本是否經法務審閱。查不到範本一律視為未審閱。 */
export function isLegalReviewed(
  contractType: ContractType,
  binding: TemplateBinding,
  registry: TemplateRegistry = TEMPLATES,
): boolean {
  return boundTemplateOf(contractType, binding, registry)?.legalReviewed === true;
}

/** 未經法務審閱的範本，文件每一頁要印的文字。已審閱回 null。查不到範本視為未審閱。 */
export function unreviewedNotice(template: ContractTemplate | null): string | null {
  if (template?.legalReviewed) return null;
  return template
    ? `${template.name}範本 v${template.version} 未經法務審閱，不得用於正式簽約`
    : '本文件的範本未經法務審閱，不得用於正式簽約';
}
