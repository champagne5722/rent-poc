// 轉租合約的類型定義（MIL-199、ADR-0030 決議 6、7）。
// 包租業者（包租業，甲方）把承租的租賃單位轉租給承租人（乙方），法定文件名是住宅轉租契約書。
// 條文依內政部公告（sublease-clauses.ts）。現況確認附件跟著轉租合約，內容存在 `statusAnnex`，
// 必附與否看簽章分流規則表（簽署序列有席位要求附件頁就必附）。簽署序列看案件種類 sublease。
// 範本 v4 起改附轉租公告的附件一「租賃標的現況確認書」，內容存在 `conditionAnnex`（#1318，master-lease-annex/sublease.ts）。
// 範本 v5 起再附附件三「包租業負責修繕項目及範圍確認書」，內容存在 `operatorRepairAnnex`（#1319，master-lease-annex/operator-repair.ts）。

import { documentNameOf, partyLabels } from '../labels';
import { SUBLEASE_MAILING_ADDRESS_LABEL } from '../labels/lease-family-labels';
import { conditionAnnexIssues } from '../master-lease-annex';
import { operatorRepairAnnexIssues, usesOperatorRepairAnnex } from '../master-lease-annex/operator-repair';
import { usesSubleaseConditionAnnex } from '../master-lease-annex/sublease';
import { statusAnnexIssues, statusAnnexRequired } from '../status-annex';
import { OPTIONAL_CLAUSE_LIBRARIES, TEMPLATES } from '../template-registry';
import type { ContractPartyRole, SubleaseContractFields } from '../types';
import {
  agreedTermIssues,
  leaseFamilyInitialFields,
  leaseFamilyListSummary,
  leaseFamilyMissingFields,
  leaseFamilyParty,
  leaseFamilyPartyIssues,
  leaseFamilyPremisesIssues,
  leaseFamilyWithParty,
  operatorRepresentativeIssues,
} from './lease-family';
import type { ContractTypeDefinition, InitialFieldsInput } from './types';

const LABELS = partyLabels('sublease');

const PARTY_FIELD_LABELS: Record<ContractPartyRole, readonly [string, string]> = {
  party_a: [`${LABELS.partyA}姓名`, `${LABELS.partyA} Email`],
  party_b: [`${LABELS.partyB}姓名`, `${LABELS.partyB} Email`],
};

/** 轉租期間不得逾包租契約的租賃期間。包租契約的期間有填時才檢核。 */
function masterLeaseTermIssues(f: SubleaseContractFields): string[] {
  const issues: string[] = [];
  if (f.masterLeaseStart && f.startDate && f.startDate < f.masterLeaseStart) issues.push('租期起日（不得早於包租契約之租賃期間）');
  if (f.masterLeaseEnd && f.endDate && f.endDate > f.masterLeaseEnd) issues.push('租期迄日（不得逾包租契約之租賃期間）');
  return issues;
}

/**
 * 次承租人的通訊地址必填（MIL-211）。依租賃住宅市場發展及管理條例第 29 條第 3 項，簽約後通知屋主要含次承租人的資訊，
 * 範本第 11 條第 1 項第 4 款的資訊是姓名與通訊地址。只認通訊地址（`terms.partyB.mailingAddress`），不用戶籍地址代替。
 */
export function subleaseMailingAddressMissing(f: SubleaseContractFields): boolean {
  return !f.terms?.partyB?.mailingAddress?.trim();
}

function missingSubleaseFields(f: SubleaseContractFields): string[] {
  const missing = leaseFamilyMissingFields('sublease', f, { partyA: PARTY_FIELD_LABELS.party_a, partyB: PARTY_FIELD_LABELS.party_b });
  if (subleaseMailingAddressMissing(f)) missing.push(SUBLEASE_MAILING_ADDRESS_LABEL);
  missing.push(...masterLeaseTermIssues(f));
  // 範本 v5 起的租賃標的（#1317），與租金支付、費用負擔、雙方約定事項（#1316）
  missing.push(...leaseFamilyPremisesIssues('sublease', f));
  missing.push(...agreedTermIssues('sublease', f));
  // 範本 v5 起的當事人與管理人員聯絡資料（#1317）。承租人的通訊地址在上面已經列過
  missing.push(...leaseFamilyPartyIssues('sublease', f));
  // 現況確認附件必附時，附件沒填完列入缺漏（MIL-71）
  if (statusAnnexRequired(f.routing, 'sublease', f)) missing.push(...statusAnnexIssues(f.statusAnnex));
  // 範本 v4 起的附件一（#1318）：沒填完的項目列入缺漏。連到附件頁要等新的填寫畫面（contract-doc/send-plan.ts 目前只連包租的附件頁）
  if (usesSubleaseConditionAnnex(f)) missing.push(...conditionAnnexIssues(f.conditionAnnex, 'sublease'));
  // 範本 v5 起的附件三（#1319）
  if (usesOperatorRepairAnnex(f)) missing.push(...operatorRepairAnnexIssues(f.operatorRepairAnnex));
  return missing;
}

/** 送簽前另檢查包租業（甲方）的代表人姓名（#1287）。 */
function missingSubleaseFieldsForSend(f: SubleaseContractFields): string[] {
  return [...missingSubleaseFields(f), ...operatorRepresentativeIssues(f, 'partyA')];
}

export const subleaseDefinition: ContractTypeDefinition<SubleaseContractFields> = {
  type: 'sublease',
  documentName: documentNameOf('sublease'),
  labels: LABELS,
  templates: TEMPLATES.sublease,
  optionalClauses: OPTIONAL_CLAUSE_LIBRARIES.sublease,

  party: leaseFamilyParty,
  withParty: leaseFamilyWithParty,
  partyFieldLabels: (role) => PARTY_FIELD_LABELS[role],
  missingFields: missingSubleaseFields,
  missingFieldsForSend: missingSubleaseFieldsForSend,
  sendSupported: true,
  requiresProperty: true,

  // 新草稿仍綁 v3（#1318、#1319：附件的新填寫畫面完成前不綁 v4、v5）。附件三由 contracts/create-draft.ts 的轉租分支從包租合約帶入。接上新版時，在這裡用 subleaseConditionAnnexOf 帶入附件一：
  // 第 12 項由設備清單帶入；包租合約有附件一時，由 contracts/create-draft.ts 的轉租分支帶入屋況
  initialFields: (input: InitialFieldsInput): SubleaseContractFields => leaseFamilyInitialFields('sublease', input),

  listSummary: leaseFamilyListSummary,
};
