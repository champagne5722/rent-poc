// 附件一「租賃標的現況確認書」給畫面的資料（#1318；住宅租賃契約書範本 v7 起，#1338）：哪一份公告、12 項的定義、已填的內容、缺漏清單，以及轉租從包租帶入的內容。
// route 在 src/app/api/contracts/[id]/condition-annex/。存草稿仍走 PUT /api/contracts/[id] 的 fields.conditionAnnex。

import { contractEquipmentAnnex } from '../equipment';
import {
  CONDITION_ANNEX_NUMBER,
  CONDITION_ANNEX_TITLE,
  CONDITION_ANNEX_VERSION,
  conditionAnnexFromEquipment,
  conditionAnnexIssueList,
  conditionAnnexItemsOf,
  leaseConditionAnnexOf,
  LEASE_CONDITION_ANNEX_EQUIPMENT_ITEM,
  LEASE_CONDITION_ANNEX_SIGNERS,
  subleaseConditionAnnexOf,
  SUBLEASE_CONDITION_ANNEX_SIGNERS,
  type ConditionAnnex,
  type ConditionAnnexIssue,
  type ConditionAnnexVariant,
} from '../master-lease-annex';
import type { ConditionAnnexGate } from '../master-lease-annex/definition';
import { annexTokens, type AnnexToken } from '../master-lease-annex/form-tokens';
import { subleaseConditionAnnexTextOf, usesSubleaseConditionAnnex } from '../master-lease-annex/sublease';
import { usesLeaseNotice } from '../contract-clauses';
import { usesConditionAnnex } from '../master-lease-clauses';
import type { OrgTx } from '../pg/with-tx';
import type { Contract, EquipmentAnnexSnapshot } from '../types';
import { getContractCaseId, getContract } from './repository';

/** 包租附件一的簽章人（ADR-0112 決議 5）。轉租的在 SUBLEASE_CONDITION_ANNEX_SIGNERS。 */
const MASTER_LEASE_SIGNERS: readonly string[] = ['出租人', '包租業', '租賃住宅管理人員'];

/** 這份合約的附件一照哪一份公告。沒有附件一（範本版本不到、別的合約類型）回 null。轉租 v4 與 v5 都是 `sublease`，文字的版本見 subleaseConditionAnnexTextOf。 */
export function conditionAnnexVariantOf(contract: Pick<Contract, 'contract_type' | 'fields'>): ConditionAnnexVariant | null {
  if (contract.contract_type === 'master_lease' && usesConditionAnnex(contract.fields)) return 'master_lease';
  if (contract.contract_type === 'sublease' && usesSubleaseConditionAnnex(contract.fields)) return 'sublease';
  if (contract.contract_type === 'lease' && usesLeaseNotice(contract.fields)) return 'lease';
  return null;
}

export interface ConditionAnnexItemView {
  no: number;
  /** 內容的標記原文（`[鍵=值]` 是勾選，`{鍵}` 是填寫處）。 */
  content: string;
  remark: string;
  /** 內容拆成畫面要畫的片段：文字、換行、勾選、填寫處。 */
  tokens: AnnexToken[];
  /** 這一項前面多問的「有、無」（住宅租賃第 3 項的車位）。選 no 時這一項不出現輸入欄，契約印 noneText。沒有時不帶這個鍵。 */
  gate?: ConditionAnnexGate;
  /** 由系統產生、不給人填的項目（住宅租賃第 12 項由設備表產生）。 */
  readonly: boolean;
}

export interface ConditionAnnexView {
  variant: ConditionAnnexVariant;
  version: number;
  title: string;
  signers: readonly string[];
  items: ConditionAnnexItemView[];
  /** 已存的內容；還沒存過時是預設內容（第 12 項由設備清單帶入）。 */
  annex: ConditionAnnex;
  issues: ConditionAnnexIssue[];
  /** 只有草稿能改，送簽之後內容凍結。 */
  editable: boolean;
}

/** 附件一的畫面資料。沒有附件一的合約回 null。 */
export function conditionAnnexViewOf(contract: Pick<Contract, 'contract_type' | 'fields' | 'status'>): ConditionAnnexView | null {
  const variant = conditionAnnexVariantOf(contract);
  if (!variant) return null;
  const fields = contract.fields as EquipmentAnnexSnapshot & { conditionAnnex?: ConditionAnnex };
  const equipment = contractEquipmentAnnex(fields);
  const annex =
    variant === 'lease'
      ? leaseConditionAnnexOf(fields.conditionAnnex, equipment)
      : (fields.conditionAnnex ?? (variant === 'sublease' ? subleaseConditionAnnexOf(undefined, equipment) : conditionAnnexFromEquipment(equipment)));
  const signers = variant === 'lease' ? LEASE_CONDITION_ANNEX_SIGNERS : variant === 'sublease' ? SUBLEASE_CONDITION_ANNEX_SIGNERS : MASTER_LEASE_SIGNERS;
  return {
    variant,
    version: CONDITION_ANNEX_VERSION,
    title: `${CONDITION_ANNEX_NUMBER}　${CONDITION_ANNEX_TITLE}`,
    signers,
    items: conditionAnnexItemsOf(variant === 'sublease' ? subleaseConditionAnnexTextOf(contract.fields) : variant).map(({ no, content, remark, gate }) => ({
      no,
      content,
      remark,
      tokens: annexTokens(content),
      ...(gate ? { gate } : {}),
      readonly: variant === 'lease' && no === LEASE_CONDITION_ANNEX_EQUIPMENT_ITEM,
    })),
    annex,
    issues: conditionAnnexIssueList(annex, variant),
    editable: contract.status === 'draft',
  };
}

/**
 * 轉租合約從包租合約帶入的附件一（subleaseConditionAnnexOf）：轉租案件連到的包租案件（前提關係 sublet_under），它目前那份包租合約的附件一。
 * 只算出內容，不寫入；畫面確認後用 PUT /api/contracts/[id] 存。包租合約沒有附件一時回 null。只讀目前組織的資料（列層級安全）。
 */
export async function masterLeaseConditionAnnexFor(tx: OrgTx, sublease: Contract): Promise<{ masterContractId: string; annex: ConditionAnnex } | null> {
  const caseId = await getContractCaseId(tx, sublease.id);
  if (!caseId) return null;
  const { rows } = await tx.query<{ contract_id: string | null }>(
    `SELECT org.case_contract_id(m.org_id, m.id) AS contract_id FROM org.cases s
       JOIN org.cases m ON m.org_id = s.org_id AND m.id = org.case_prerequisite_id(s.org_id, s.id, 'sublet_under')
      WHERE s.id = $1`,
    [caseId],
  );
  const masterContractId = rows[0]?.contract_id;
  if (!masterContractId) return null;
  const master = await getContract(tx, masterContractId);
  // 包租範本 v3 以下沒有附件一，欄位裡殘留的內容也不帶
  if (master?.contract_type !== 'master_lease' || !usesConditionAnnex(master.fields) || !master.fields.conditionAnnex) return null;
  return { masterContractId, annex: subleaseConditionAnnexOf(master.fields.conditionAnnex, contractEquipmentAnnex(sublease.fields as EquipmentAnnexSnapshot)) };
}
