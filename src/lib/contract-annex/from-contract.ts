import { boundTemplateVersion } from '../contract-clauses';
import { signingMethodOf } from '../contracts/signing-method';
import { partyOf } from '../contract-types';
import { printedPartyName } from '../contract-types/signatory';
import { contractStatusLabel } from '../status-presentation';
import type { Contract } from '../types';
import { blankConditionAnnex } from '../master-lease-annex';
import { contractDatePrintOf } from '../master-lease-annex/contract-date';
import { blankRepairAnnex } from '../master-lease-annex/repair';
import { boundTemplateOf, unreviewedNotice } from '../template-registry';
import { ANNEX_LOCKED_REASON, ANNEX_META, ANNEX_NO_EDIT_REASON, type AnnexKind, type ContractAnnexView } from './view';

// 資料庫的合約換成附件頁的資料形狀（#862）。純函式，載入在 load.ts。
// 附件在合約欄位：fields.conditionAnnex、fields.repairAnnex；包租契約書範本 v4 起才有附件（v3 以下不印），沒有附件的合約回 null。
// 只有草稿可以改寫：合約離開草稿之後內容凍結（data-model 2.2）。

/** 包租契約書附上附件一、附件三的範本版本。 */
export const ANNEX_SINCE_TEMPLATE_VERSION = 4;

/** 這份合約有沒有附件頁：包租契約書，範本 v4 以上。文件頁的「附件」區段與附件頁的載入用同一個判斷。 */
export function hasAnnexPages(contract: Pick<Contract, 'contract_type' | 'fields'>): boolean {
  return contract.contract_type === 'master_lease' && boundTemplateVersion(contract.fields) >= ANNEX_SINCE_TEMPLATE_VERSION;
}

export function annexViewOfContract(
  contract: Contract,
  caseRecord: { id: string; title: string },
  hostName: string,
  kind: AnnexKind,
  /** 登入者能不能編輯這份草稿（readDocPermissions().canWrite，和儲存 API 的授權同一份規則）。 */
  access: { canWrite: boolean },
): ContractAnnexView | null {
  if (contract.contract_type !== 'master_lease' || !hasAnnexPages(contract)) return null;
  const { fields } = contract;
  const isDraft = contract.status === 'draft';
  const editable = isDraft && access.canWrite;
  const statusLabel = contractStatusLabel(contract.status, contract.contract_type);
  const lessorName = partyOf(contract, 'party_a').name;
  const operatorName = printedPartyName(contract, 'party_b');
  const meta = ANNEX_META[kind];
  const signingMethod = signingMethodOf(contract);
  return {
    id: contract.id,
    caseId: caseRecord.id,
    caseTitle: caseRecord.title,
    documentName: '住宅包租契約書',
    kind,
    ...meta,
    statusLabel,
    signingMethod,
    host: hostName,
    lessorName,
    // 附件三本文的包租業與 PDF（pdf-repair-annex.ts 的 fields.tenantName）同一來源：合約上的包租業，不是組織名稱
    operatorName,
    contractDate: fields.contractDate ?? null,
    contractDatePrint: contractDatePrintOf(fields, signingMethod),
    editable,
    lockedReason: editable ? null : isDraft ? ANNEX_NO_EDIT_REASON : ANNEX_LOCKED_REASON,
    // 和 PDF（pdf-lease-family.ts）同一個函式、同一個範本
    legalNotice: unreviewedNotice(boundTemplateOf(contract.contract_type, fields)),
    conditionAnnex: fields.conditionAnnex ?? blankConditionAnnex(),
    repairAnnex: fields.repairAnnex ?? blankRepairAnnex(),
    facts: [
      { label: '狀態', value: statusLabel },
      { label: '合約', value: '住宅包租契約書' },
      { label: '出租人', value: lessorName },
      { label: '包租業', value: operatorName },
      { label: '簽章', value: meta.signers.join('、') },
    ],
  };
}
