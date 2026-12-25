// 住宅租賃契約書附件三「承租人負責修繕項目及範圍確認書」給畫面的資料（#1338）：定義、已填的內容、明細表的列與缺漏清單。
// route 在 src/app/api/contracts/[id]/tenant-repair-annex/。存草稿走 PUT /api/contracts/[id] 的 fields.tenantRepairAnnex。

import { usesLeaseNotice } from '../contract-clauses';
import { contractEquipmentAnnex } from '../equipment';
import {
  TENANT_REPAIR_ANNEX_NUMBER,
  TENANT_REPAIR_ANNEX_TITLE,
  TENANT_REPAIR_ANNEX_VERSION,
  TENANT_REPAIR_BASIC_DATA_CLAUSE,
  TENANT_REPAIR_CLAUSE_REF,
  TENANT_REPAIR_COLUMNS,
  TENANT_REPAIR_CONTACTS,
  TENANT_REPAIR_CONTACT_LABELS,
  TENANT_REPAIR_EXPLANATION,
  TENANT_REPAIR_SCHEDULE_TITLE,
  TENANT_REPAIR_SIGNERS,
  TENANT_REPAIR_ZONES,
  TENANT_REPAIR_ZONE_LABELS,
  blankTenantRepairAnnex,
  tenantRepairAnnexIssueList,
  tenantRepairRowsOf,
  type TenantRepairAnnex,
  type TenantRepairAnnexIssue,
  type TenantRepairContact,
  type TenantRepairPrintedRow,
  type TenantRepairZone,
} from '../lease-notice/repair-annex';
import type { Contract, LeaseContractFields } from '../types';

export interface TenantRepairAnnexView {
  version: number;
  title: string;
  scheduleTitle: string;
  /** 給承租人看的說明：列出的項目壞了由承租人修，其他由出租人修。 */
  explanation: string;
  /** 開頭「茲依本契約第＿點第＿項」與附註 3「同本契約第＿點」由系統填的條次。 */
  clauseRef: string;
  basicDataClause: string;
  signers: readonly string[];
  columns: readonly string[];
  zones: { value: TenantRepairZone; label: string }[];
  contacts: { value: TenantRepairContact; label: string }[];
  /** 已存的內容；還沒存過時是空白的附件三。 */
  annex: TenantRepairAnnex;
  /** 明細表的列：設備表裡承租人修的列（唯讀，只能選範圍）與直接加的列。 */
  rows: TenantRepairPrintedRow[];
  issues: TenantRepairAnnexIssue[];
  /** 只有草稿能改，送簽之後內容凍結。 */
  editable: boolean;
}

/** 附件三的畫面資料。住宅租賃契約書範本 v7 起才有，其他合約回 null。 */
export function tenantRepairAnnexViewOf(contract: Pick<Contract, 'contract_type' | 'fields' | 'status'>): TenantRepairAnnexView | null {
  if (contract.contract_type !== 'lease' || !usesLeaseNotice(contract.fields)) return null;
  const fields = contract.fields as LeaseContractFields;
  const equipment = contractEquipmentAnnex(fields);
  const annex = fields.tenantRepairAnnex ?? blankTenantRepairAnnex();
  return {
    version: TENANT_REPAIR_ANNEX_VERSION,
    title: `${TENANT_REPAIR_ANNEX_NUMBER}　${TENANT_REPAIR_ANNEX_TITLE}`,
    scheduleTitle: TENANT_REPAIR_SCHEDULE_TITLE,
    explanation: TENANT_REPAIR_EXPLANATION,
    clauseRef: TENANT_REPAIR_CLAUSE_REF,
    basicDataClause: TENANT_REPAIR_BASIC_DATA_CLAUSE,
    signers: TENANT_REPAIR_SIGNERS,
    columns: TENANT_REPAIR_COLUMNS,
    zones: TENANT_REPAIR_ZONES.map((value) => ({ value, label: TENANT_REPAIR_ZONE_LABELS[value] })),
    contacts: TENANT_REPAIR_CONTACTS.map((value) => ({ value, label: TENANT_REPAIR_CONTACT_LABELS[value] })),
    annex,
    rows: tenantRepairRowsOf(annex, equipment),
    issues: tenantRepairAnnexIssueList(annex, equipment),
    editable: contract.status === 'draft',
  };
}
