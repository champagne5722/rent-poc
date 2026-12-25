// 住宅轉租契約書附件三「包租業負責修繕項目及範圍確認書」給畫面的資料（#1319）：分區的設備、選項、已填的內容與缺漏清單。
// route 在 src/app/api/contracts/[id]/operator-repair-annex/。存草稿走 PUT /api/contracts/[id] 的 fields.operatorRepairAnnex。

import {
  OPERATOR_REPAIR_ANNEX_NUMBER,
  OPERATOR_REPAIR_ANNEX_TITLE,
  OPERATOR_REPAIR_ANNEX_VERSION,
  OPERATOR_REPAIR_BASIC_DATA_CLAUSE,
  OPERATOR_REPAIR_CLAUSE_REF,
  OPERATOR_REPAIR_COLUMNS,
  OPERATOR_REPAIR_NOTES,
  OPERATOR_REPAIR_SCHEDULE_TITLE,
  OPERATOR_REPAIR_SIGNERS,
  blankOperatorRepairAnnex,
  operatorRepairAnnexIssueList,
  usesOperatorRepairAnnex,
  type OperatorRepairAnnex,
  type OperatorRepairAnnexIssue,
} from '../master-lease-annex/operator-repair';
import { REPAIR_ANNEX_ITEMS } from '../master-lease-annex/repair-rows';
import type { Contract, SubleaseContractFields } from '../types';

interface Option<V extends string> {
  value: V;
  label: string;
}

export interface OperatorRepairAnnexView {
  version: number;
  title: string;
  scheduleTitle: string;
  /** 指到附件三的條次，與包租業基本資料的條次。 */
  clauseRef: string;
  basicDataClause: string;
  signers: readonly string[];
  columns: readonly string[];
  /** 公告列出的設備，依區域。`key` 是 `annex.entries` 的鍵。自己加的設備放 `annex.extras`，印在「其他」區域。 */
  areas: { area: string; items: { key: string; label: string }[] }[];
  handovers: Option<'as_is' | 'after_repair'>[];
  repairs: Option<'yes' | 'no'>[];
  contacts: Option<'clause' | 'other'>[];
  /** 公告附註 1 到 5 的說明，第 5 條只有標題（選項在 `contacts`）。 */
  notes: readonly string[];
  /** 已存的內容；還沒存過時是空白的附件三。 */
  annex: OperatorRepairAnnex;
  issues: OperatorRepairAnnexIssue[];
  /** 只有草稿能改，送簽之後內容凍結。 */
  editable: boolean;
}

/** 附件三的畫面資料。住宅轉租契約書範本 v5 起才有，其他合約回 null。 */
export function operatorRepairAnnexViewOf(contract: Pick<Contract, 'contract_type' | 'fields' | 'status'>): OperatorRepairAnnexView | null {
  if (contract.contract_type !== 'sublease' || !usesOperatorRepairAnnex(contract.fields)) return null;
  const annex = (contract.fields as SubleaseContractFields).operatorRepairAnnex ?? blankOperatorRepairAnnex();
  return {
    version: OPERATOR_REPAIR_ANNEX_VERSION,
    title: `${OPERATOR_REPAIR_ANNEX_NUMBER}　${OPERATOR_REPAIR_ANNEX_TITLE}`,
    scheduleTitle: OPERATOR_REPAIR_SCHEDULE_TITLE,
    clauseRef: OPERATOR_REPAIR_CLAUSE_REF,
    basicDataClause: OPERATOR_REPAIR_BASIC_DATA_CLAUSE,
    signers: OPERATOR_REPAIR_SIGNERS,
    columns: OPERATOR_REPAIR_COLUMNS,
    areas: REPAIR_ANNEX_ITEMS.map(([area, items]) => ({ area, items: items.map((label) => ({ key: `${area}:${label}`, label })) })),
    handovers: [
      { value: 'as_is', label: '現狀' },
      { value: 'after_repair', label: '修繕後點交' },
    ],
    repairs: [
      { value: 'yes', label: '有' },
      { value: 'no', label: '無' },
    ],
    contacts: [
      { value: 'clause', label: `同本契約${OPERATOR_REPAIR_BASIC_DATA_CLAUSE}包租業基本資料` },
      { value: 'other', label: '其他聯絡方式' },
    ],
    notes: OPERATOR_REPAIR_NOTES,
    annex,
    issues: operatorRepairAnnexIssueList(annex),
    editable: contract.status === 'draft',
  };
}
