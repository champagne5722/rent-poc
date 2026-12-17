// 委託管理合約的類型定義（MIL-73、MIL-74、MIL-238）。
// 欄位是兩方當事人、委託期間與報酬約定。委託標的清單與委託範圍存在子表（src/lib/mandate-schedule），
// 受託人的執業主體與專任管理人員存成案件成員，兩者都不在欄位裡。送簽屬 MIL-77。

import { TERMS, documentNameOf, partyLabels } from '../labels';
import { mandateItemsIssues } from '../mandate-schedule';
import { managementNoticeInputIssueItems, managementNoticeSendIssues, type ManagementWizardStepGroup } from '../management-notice-fields';
import { currentTemplate, OPTIONAL_CLAUSE_LIBRARIES, TEMPLATES } from '../template-registry';
import type { ContractPartyRole, ManagementContractFields } from '../types';
import type {
  ContractAttachments,
  ContractListSummary,
  ContractTypeDefinition,
  InitialFieldsInput,
  ManagementPartyFields,
  PartyIdentity,
} from './types';

const LABELS = partyLabels('management');
const EMAIL_PATTERN = /.+@.+\..+/;

const PARTY_FIELD_LABELS: Record<ContractPartyRole, readonly [string, string]> = {
  party_a: [`${TERMS.mandator}姓名`, `${TERMS.mandator} Email`],
  party_b: [`${TERMS.mandatary}姓名`, `${TERMS.mandatary} Email`],
};

/** 報酬約定的檢核。百分比限 0 到 100，固定金額不得為負。 */
function missingFee(f: ManagementContractFields): string[] {
  if (f.feeMode == null) return ['報酬約定'];
  if (f.feeValue == null) return ['報酬金額'];
  if (f.feeMode === 'rent_percentage' && (f.feeValue < 0 || f.feeValue > 100)) {
    return ['報酬金額（百分比要在 0 到 100 之間）'];
  }
  if (f.feeValue < 0) return ['報酬金額（不得為負）'];
  return [];
}

/**
 * wizard 的必填檢核。沒有帶委託標的清單（呼叫端沒載入）時不檢查清單。
 * 範本 v3（MIL-238）起另檢查有填的值的格式與不得記載事項；必填的公告欄位只在送簽前檢核（`missingManagementFieldsForSend`）。
 */
function missingManagementFields(f: ManagementContractFields, attachments?: ContractAttachments): string[] {
  return missingManagementFieldsByStep(f, attachments).map((item) => item.label);
}

/**
 * 同 `missingManagementFields`，每一項多標明填這個欄位的精靈步驟（#261）。標籤與順序和 `missingManagementFields` 相同。
 * 雙方、期間、報酬約定與其他約定事項在「雙方與期間」，其餘在「委託內容」。
 */
function missingManagementFieldsByStep(
  f: ManagementContractFields,
  attachments?: ContractAttachments,
): Array<{ label: string; step: ManagementWizardStepGroup }> {
  const missing: Array<{ label: string; step: ManagementWizardStepGroup }> = [];
  const add = (label: string, step: ManagementWizardStepGroup) => missing.push({ label, step });
  const [mandatorName, mandatorEmail] = PARTY_FIELD_LABELS.party_a;
  const [mandataryName, mandataryEmail] = PARTY_FIELD_LABELS.party_b;
  if (!f.mandatorName.trim()) add(mandatorName, 'parties');
  if (!EMAIL_PATTERN.test(f.mandatorEmail)) add(mandatorEmail, 'parties');
  if (!f.mandataryName.trim()) add(mandataryName, 'parties');
  if (!EMAIL_PATTERN.test(f.mandataryEmail)) add(mandataryEmail, 'parties');
  if (!f.termStart) add('委託期間起日', 'parties');
  if (!f.termEnd) add('委託期間迄日', 'parties');
  else if (f.termStart && f.termEnd < f.termStart) add('委託期間迄日（不得早於起日）', 'parties');
  for (const label of missingFee(f)) add(label, 'parties');
  if (attachments?.mandateItems && mandateItemsIssues(attachments.mandateItems).length > 0) {
    add('委託標的清單', 'content');
  }
  for (const item of managementNoticeInputIssueItems(f)) add(item.label, item.step);
  return missing;
}

/**
 * 送簽前伺服器端的必填檢核：wizard 的檢核加上範本 v3 的公告欄位（標示、報酬的給付、項目、當事人資料、現況確認書）。
 * v2 以下的合約只有 wizard 的檢核，維持原樣。
 */
function missingManagementFieldsForSend(f: ManagementContractFields, attachments?: ContractAttachments): string[] {
  return [...missingManagementFields(f, attachments), ...managementNoticeSendIssues(f, attachments?.mandateItems)];
}

export const managementDefinition: ContractTypeDefinition<ManagementContractFields> = {
  type: 'management',
  documentName: documentNameOf('management'),
  labels: LABELS,
  templates: TEMPLATES.management,
  optionalClauses: OPTIONAL_CLAUSE_LIBRARIES.management,

  party(fields: ManagementPartyFields, role): PartyIdentity {
    return role === 'party_a'
      ? { name: fields.mandatorName, email: fields.mandatorEmail }
      : { name: fields.mandataryName, email: fields.mandataryEmail };
  },

  withParty(fields, role, person) {
    return role === 'party_a'
      ? { ...fields, mandatorName: person.name, mandatorEmail: person.email }
      : { ...fields, mandataryName: person.name, mandataryEmail: person.email };
  },

  partyFieldLabels: (role) => PARTY_FIELD_LABELS[role],
  missingFields: missingManagementFields,
  missingFieldsByStep: missingManagementFieldsByStep,
  missingFieldsForSend: missingManagementFieldsForSend,
  // MIL-212 資料段一開放送簽：簽署序列照規則表（委託人、專任管理人員、受託人，§32 第 1 項第 1 款），
  // 送出與完成由案件與合約的訂閱者接線（case-store/contract-subscription.ts）
  sendSupported: true,
  requiresProperty: false,

  // 建立草稿：綁定範本最新版本。沒有選用條款，租賃單位在委託標的清單，不在欄位快照
  initialFields({ routing }: InitialFieldsInput): ManagementContractFields {
    const template = currentTemplate('management');
    return {
      ...(routing ? { routing } : {}),
      mandatorName: '',
      mandatorEmail: '',
      mandataryName: '',
      mandataryEmail: '',
      termStart: '',
      termEnd: '',
      feeMode: null,
      feeValue: null,
      extra: '',
      ...(template ? { templateId: template.id, templateVersion: template.version, clauses: [] } : {}),
    };
  },

  listSummary(fields): ContractListSummary {
    return {
      propertyName: null,
      rent: null,
      partyB: { name: fields.mandataryName, email: fields.mandataryEmail },
      period: fields.termStart && fields.termEnd ? [fields.termStart, fields.termEnd] : null,
    };
  },
};

/** 第②步表單真正編輯的欄位；日期在 UI 端轉成 YYYY-MM-DD 字串後才進來。受託人兩欄由當事人簽署人帶入，表單不一定有。 */
export type ManagementEditableValues = Partial<
  Pick<
    ManagementContractFields,
    | 'mandatorName'
    | 'mandatorEmail'
    | 'mandataryName'
    | 'mandataryEmail'
    | 'termStart'
    | 'termEnd'
    | 'feeMode'
    | 'feeValue'
  >
>;

/**
 * 把第②步表單的值併回草稿欄位快照。底稿是草稿當下的完整欄位，範本綁定與分流條件原樣留著。
 * 沒填的正規化成空字串或 null。受託人兩欄沒給時沿用底稿，因為這兩欄在選定當事人簽署人時就已寫進底稿。
 */
export function mergeManagementFields(
  base: ManagementContractFields,
  values: ManagementEditableValues,
): ManagementContractFields {
  return {
    ...base,
    mandatorName: values.mandatorName ?? '',
    mandatorEmail: values.mandatorEmail ?? '',
    mandataryName: values.mandataryName ?? base.mandataryName,
    mandataryEmail: values.mandataryEmail ?? base.mandataryEmail,
    termStart: values.termStart ?? '',
    termEnd: values.termEnd ?? '',
    feeMode: values.feeMode ?? null,
    feeValue: values.feeValue ?? null,
  };
}
