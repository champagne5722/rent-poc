import { boundTemplateVersion } from '../contract-clauses';
import { partyOf } from '../contract-types';
import { contractStatusLabel } from '../status-presentation';
import type { Contract } from '../types';
import { blankConditionAnnex } from '../master-lease-annex';
import { blankRepairAnnex } from '../master-lease-annex/repair';
import { ANNEX_LOCKED_REASON, ANNEX_META, type AnnexKind, type ContractAnnexView } from './view';

// 資料庫的合約換成附件頁的資料形狀（#862）。純函式，載入在 load.ts。
// 附件在合約欄位：fields.conditionAnnex、fields.repairAnnex；包租契約書範本 v4 起才有附件（v3 以下不印），沒有附件的合約回 null。
// 只有草稿可以改寫：合約離開草稿之後內容凍結（data-model 2.2）。

/** 包租契約書附上附件一、附件三的範本版本。 */
export const ANNEX_SINCE_TEMPLATE_VERSION = 4;

export function annexViewOfContract(
  contract: Contract,
  caseRecord: { id: string; title: string },
  hostName: string,
  kind: AnnexKind,
): ContractAnnexView | null {
  if (contract.contract_type !== 'master_lease' || boundTemplateVersion(contract.fields) < ANNEX_SINCE_TEMPLATE_VERSION) return null;
  const { fields } = contract;
  const editable = contract.status === 'draft';
  const statusLabel = contractStatusLabel(contract.status, contract.contract_type);
  const lessorName = partyOf(contract, 'party_a').name;
  const meta = ANNEX_META[kind];
  return {
    id: contract.id,
    caseId: caseRecord.id,
    caseTitle: caseRecord.title,
    documentName: '住宅包租契約書',
    kind,
    ...meta,
    statusLabel,
    host: hostName,
    lessorName,
    operatorName: hostName,
    contractDate: fields.contractDate ?? null,
    editable,
    lockedReason: editable ? null : ANNEX_LOCKED_REASON,
    conditionAnnex: fields.conditionAnnex ?? blankConditionAnnex(),
    repairAnnex: fields.repairAnnex ?? blankRepairAnnex(),
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '合約', value: '住宅包租契約書' },
      { label: '出租人', value: lessorName },
      { label: '包租業', value: hostName },
      { label: '簽章', value: meta.signers.join('、') },
    ],
  };
}
