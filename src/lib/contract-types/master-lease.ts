// 包租合約的類型定義（MIL-199、ADR-0030 決議 6）。
// 屋主（出租人，甲方）把租賃單位出租給包租業者（包租業，乙方）並同意它轉租，法定文件名是住宅包租契約書。
// 條文依內政部公告（master-lease-clauses.ts）。範本 v4 的附件一「租賃標的現況確認書」存在 `conditionAnnex`，附件三存在 `repairAnnex`（#862），立約日存在 `contractDate`（範本 v5 起只有紙本簽署要填，#1315）。簽署序列看案件種類 master_lease（簽章分流規則表不動）。

import { documentNameOf, partyLabels } from '../labels';
import { conditionAnnexFromEquipment, conditionAnnexIssues } from '../master-lease-annex';
import { blankRepairAnnex, repairAnnexIssues } from '../master-lease-annex/repair';
import { usesConditionAnnex } from '../master-lease-clauses';
import { isCalendarDate } from '../review-period';
import { requiresContractDate } from '../master-lease-annex/contract-date';
import { subleaseConsentIssues, subleaseConsentOfMasterLease } from '../sublease-consent';
import { OPTIONAL_CLAUSE_LIBRARIES, TEMPLATES } from '../template-registry';
import type { ContractPartyRole, MasterLeaseContractFields } from '../types';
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
import type { ContractAttachments, ContractTypeDefinition, InitialFieldsInput } from './types';

const LABELS = partyLabels('master_lease');

const PARTY_FIELD_LABELS: Record<ContractPartyRole, readonly [string, string]> = {
  party_a: [`${LABELS.partyA}姓名`, `${LABELS.partyA} Email`],
  party_b: [`${LABELS.partyB}姓名`, `${LABELS.partyB} Email`],
};

function missingMasterLeaseFields(f: MasterLeaseContractFields): string[] {
  return leaseFamilyMissingFields('master_lease', f, { partyA: PARTY_FIELD_LABELS.party_a, partyB: PARTY_FIELD_LABELS.party_b });
}

/**
 * 送簽前另檢查包租業的代表人姓名。範本 v4 起，另檢查立約日、附件一、附件三，以及由契約帶出的附件二（ADR-0112 決議 5）。
 * 範本 v6 起，另檢查租賃標的（#1317），租金支付、費用負擔與雙方約定事項（#1316），與當事人和管理人員的聯絡資料（#1317）。
 * 立約日：v4 一律要填；v5 起只有紙本要填，線上與還沒選簽署方式都不要求（#1315、#1137）。
 */
function missingMasterLeaseFieldsForSend(f: MasterLeaseContractFields, attachments?: ContractAttachments): string[] {
  // 包租業（乙方）的代表人姓名，各版範本的當事人基本資料條都印（#1287）
  const missing = [...missingMasterLeaseFields(f), ...operatorRepresentativeIssues(f, 'partyB')];
  if (!usesConditionAnnex(f)) return missing;
  const method = attachments?.signingMethod ?? null;
  const consent = subleaseConsentOfMasterLease(f, method);
  const premises = leaseFamilyPremisesIssues('master_lease', f);
  return [
    ...missing,
    ...premises,
    ...agreedTermIssues('master_lease', f),
    ...leaseFamilyPartyIssues('master_lease', f),
    ...(requiresContractDate(f, method) && !isCalendarDate(f.contractDate) ? ['立約日'] : []),
    ...conditionAnnexIssues(f.conditionAnnex),
    ...repairAnnexIssues(f.repairAnnex),
    // 契約欄位缺漏時附件二也會缺同樣的欄位，只在契約填完後才列。範本 v6 起的轉租範圍取自租賃標的（#1317），所以也要等它填完
    ...(missing.length === 0 && premises.length === 0 && consent ? subleaseConsentIssues(consent).map((issue) => `附件二：${issue}`) : []),
  ];
}

export const masterLeaseDefinition: ContractTypeDefinition<MasterLeaseContractFields> = {
  type: 'master_lease',
  documentName: documentNameOf('master_lease'),
  labels: LABELS,
  templates: TEMPLATES.master_lease,
  optionalClauses: OPTIONAL_CLAUSE_LIBRARIES.master_lease,

  party: leaseFamilyParty,
  withParty: leaseFamilyWithParty,
  partyFieldLabels: (role) => PARTY_FIELD_LABELS[role],
  missingFields: missingMasterLeaseFields,
  missingFieldsForSend: missingMasterLeaseFieldsForSend,
  sendSupported: true,
  requiresProperty: true,

  initialFields: (input: InitialFieldsInput): MasterLeaseContractFields => {
    const fields: MasterLeaseContractFields = leaseFamilyInitialFields('master_lease', input);
    if (!usesConditionAnnex(fields)) return fields;
    return { ...fields, contractDate: '', conditionAnnex: conditionAnnexFromEquipment(fields.equipmentAnnex ?? []), repairAnnex: blankRepairAnnex() };
  },

  listSummary: leaseFamilyListSummary,
};
