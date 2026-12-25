// 範本登錄（MIL-73、ADR-0005）：平台提供的範本依合約類型查詢，法務審閱旗標也在這裡。
// 只有純資料與純函式，沒有 fs，client 端的 wizard 也能引用。
//
// 新增合約類型的範本時，只在 TEMPLATES 與 OPTIONAL_CLAUSE_LIBRARIES 加一列。
// 範本與選用條款的版本、快照與升版機制仍在 clause-library.ts，這裡不重寫。

import {
  DEFAULT_TEMPLATE,
  LEASE_TEMPLATE_V7,
  DEFAULT_TEMPLATE_V2,
  DEFAULT_TEMPLATE_V3,
  DEFAULT_TEMPLATE_V4,
  DEFAULT_TEMPLATE_V5,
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
  MASTER_LEASE_TEMPLATE_V6,
  OPTIONAL_CLAUSES,
  SUBLEASE_TEMPLATE,
  SUBLEASE_TEMPLATE_V1,
  SUBLEASE_TEMPLATE_V2,
  SUBLEASE_TEMPLATE_V4,
  SUBLEASE_TEMPLATE_V5,
} from './clause-library';
import type { ContractType } from './labels';
import type { ContractTemplate, OptionalClause, TemplateBinding } from './types';

/** 各合約類型的範本，版本由舊到新。 */
export type TemplateRegistry = Readonly<Record<ContractType, readonly ContractTemplate[]>>;

/** 各合約類型提供的範本。 */
export const TEMPLATES: TemplateRegistry = {
  lease: [DEFAULT_TEMPLATE_V2, DEFAULT_TEMPLATE_V3, DEFAULT_TEMPLATE_V4, DEFAULT_TEMPLATE_V5, DEFAULT_TEMPLATE, LEASE_TEMPLATE_V7],
  management: [MANAGEMENT_TEMPLATE_V1, MANAGEMENT_TEMPLATE_V2, MANAGEMENT_TEMPLATE_V3, MANAGEMENT_TEMPLATE_V4, MANAGEMENT_TEMPLATE_V5, MANAGEMENT_TEMPLATE],
  master_lease: [MASTER_LEASE_TEMPLATE_V1, MASTER_LEASE_TEMPLATE_V2, MASTER_LEASE_TEMPLATE_V3, MASTER_LEASE_TEMPLATE_V4, MASTER_LEASE_TEMPLATE, MASTER_LEASE_TEMPLATE_V6],
  sublease: [SUBLEASE_TEMPLATE_V1, SUBLEASE_TEMPLATE_V2, SUBLEASE_TEMPLATE, SUBLEASE_TEMPLATE_V4, SUBLEASE_TEMPLATE_V5],
  letting_mandate: [LETTING_MANDATE_TEMPLATE],
};

/**
 * 新建草稿綁的範本版本上限（#1335）。有列的合約類型，經 `currentTemplate` 建立的新草稿綁「不超過上限的最新版本」；沒有列的綁最新版本。
 * 已登錄的新版本（例如租賃 v7）照常存在，明確綁定它的合約照新版的條文、選擇項目與送簽檢查（boundTemplateOf 查得到）。
 * 用途：新版本要使用者在新的簽約頁填新欄位，而新的簽約頁還沒串接。舊的草稿頁沒有那些欄位，新草稿綁新版本會永遠卡在送簽前還差。
 * 這張表不是唯一的一處：clause-library.ts 的 `bindTemplate`、`upgradeNotice` 與 `upgradedTemplateBinding` 沒帶範本時用 `DEFAULT_TEMPLATE`，
 * 而 clause-library 不能引用本檔（會循環引用）。所以打開上限時必須一起改 `DEFAULT_TEMPLATE`，
 * 漏改時 template-registry.test.ts 的一致性測試（DEFAULT_TEMPLATE 必須等於 currentTemplate('lease')）會失敗。
 * 委託租賃合約（letting-mandate/index.ts）直接綁定自己的範本，不經過這張表，目前只有一版。
 * 打開的條件：新的簽約頁串接完成，能填下列每一項；而且畫面能顯示送簽前檢查的缺漏與提醒。只填得了一部分時不得打開，草稿會永遠卡在送簽前還差。
 * - lease：上限 6。v7 要能填：雙方約定事項 `leaseTerms`（#1335）；租金支付、費用與稅費 `paymentTerms`（#1336）；租賃標的 `premises` 與 `premisesTerms`、出租一部分時的位置格局示意圖、
 *   當事人的地址與電話 `partyA` 與 `partyB`（#1337）；附件一「租賃標的現況確認書」`conditionAnnex` 與附件三「承租人負責修繕項目及範圍確認書」`tenantRepairAnnex`（#1338）。打開時刪掉這一列，並把 `DEFAULT_TEMPLATE` 換成 v7。
 * - master_lease：上限 5。v6 要能填：`paymentTerms` 與 `leaseTerms`，由雙方選，沒有系統預設值（#1316）；`premises`、`premisesTerms`、示意圖，
 *   當事人與管理人員的聯絡資料 `terms.partyA`、`terms.partyB`、`terms.manager`（#1317）。打開時刪掉這一列。
 * - sublease：上限 3。v5 要能填：和包租 v6 相同的各項（#1316、#1317），加上附件一的 12 項（#1318）與附件三的修繕項目（#1319）。打開時刪掉這一列，新草稿綁 v5。
 * 打開之後不得退回舊版：續約會把已約定的費用負擔帶進欄位，舊版的條文卻不印，雙方約定的內容就從契約漏掉（#1492）。
 * 轉租等其他類型的新版本也用這張表，不另做一套。
 * 上限以上的版本在開發與測試環境用環境變數指定（contracts/unopened-template.ts，#1492）。存草稿不能換版本（contracts/template-lock.ts）。
 */
export const NEW_DRAFT_VERSION_CAP: Readonly<Partial<Record<ContractType, number>>> = {
  lease: 6,
  master_lease: 5,
  sublease: 3,
};

/** 各合約類型的選用條款庫（新草稿用）。委託管理、包租與轉租合約沒有選用條款。租賃合約範本 v7 起的條款庫見 clause-library 的 defaultLibraryOf。 */
export const OPTIONAL_CLAUSE_LIBRARIES: Readonly<Record<ContractType, readonly OptionalClause[]>> = {
  lease: OPTIONAL_CLAUSES,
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

/** 建約時綁定的範本：該類型不超過 NEW_DRAFT_VERSION_CAP 的最新版本，沒有上限時是最新的版本。沒有範本回 null。 */
export function currentTemplate(
  contractType: ContractType,
  registry: TemplateRegistry = TEMPLATES,
  caps: Readonly<Partial<Record<ContractType, number>>> = NEW_DRAFT_VERSION_CAP,
): ContractTemplate | null {
  const cap = caps[contractType];
  const templates = templatesFor(contractType, registry);
  return (cap === undefined ? templates : templates.filter((t) => t.version <= cap)).at(-1) ?? null;
}

/** 這個類型登錄的最新版本，不看新草稿的上限。 */
export function latestTemplate(contractType: ContractType, registry: TemplateRegistry = TEMPLATES): ContractTemplate | null {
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
