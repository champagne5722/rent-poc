// 租賃合約的類型定義（MIL-73）。欄位檢核、建立草稿與當事人取值都是原本散在 wizard、
// POST /api/contracts 與送簽流程的租賃邏輯，搬到這裡，行為不變。

import { bindTemplate, upgradedTemplateBinding } from '../clause-library';
import { usesLeaseNotice } from '../contract-clauses';
import { contractEquipmentAnnex } from '../equipment';
import { tenantRepairAnnexIssues } from '../lease-notice/repair-annex';
import { leaseNoticeTermIssues } from '../lease-notice/terms';
import { partyContactIssues } from '../lease-party-contact/terms';
import { premisesIssues } from '../lease-premises/terms';
import { paymentTermsWithAnnexFees } from '../lease-payment-terms/annex-fees';
import { rentDepositIssues } from '../lease-payment-terms/rent-deposit';
import { LEASE_PAYMENT_PROFILE, paymentTermIssues, PREFILLED_PAY_DAY } from '../lease-payment-terms/terms';
import { conditionAnnexIssues } from '../master-lease-annex';
import { documentNameOf, partyLabels } from '../labels';
import { anchorKeyText } from '../properties/anchor-display';
import { statusAnnexIssues, statusAnnexRequired } from '../status-annex';
import { OPTIONAL_CLAUSE_LIBRARIES, TEMPLATES, currentTemplate } from '../template-registry';
import type { ContractPartyRole, ContractTemplate, LeaseContractFields, LeaseTermsFields, OptionalClause } from '../types';
import { noticeLimitIssues } from './lease-family';
import type { ContractListSummary, ContractTypeDefinition, InitialFieldsInput, LeasePartyFields, PartyIdentity } from './types';

const LABELS = partyLabels('lease');
const EMAIL_PATTERN = /.+@.+\..+/;

// 承租人先簽（ADR-0003）：確認頁對出租人說明送簽後的預期。確認頁的說明由簽署序列產生（MIL-72），
// 稱謂用法定稱謂（MIL-232）。測試用這個常數確認自管租賃合約產生的說明。
export const TENANT_FIRST_NOTICE = `送簽後由${LABELS.partyB}先簽，完成後才輪到${LABELS.partyA}簽署，雙方都簽完合約才成立。`;

const PARTY_FIELD_LABELS: Record<ContractPartyRole, readonly [string, string]> = {
  party_a: [`${LABELS.partyA}姓名`, `${LABELS.partyA} Email`],
  party_b: [`${LABELS.partyB}姓名`, `${LABELS.partyB} Email`],
};

/**
 * 第②步的必填欄位檢核，回傳缺漏欄位的標籤。
 * 必填集合與送簽的後端驗證（missingFieldsForSend）一致，額外多擋租期方向顛倒。
 */
export function leaseMissingFields(fields: LeaseContractFields): string[] {
  const missing: string[] = [];
  if (!fields.landlordName.trim()) missing.push(PARTY_FIELD_LABELS.party_a[0]);
  if (!EMAIL_PATTERN.test(fields.landlordEmail)) missing.push(PARTY_FIELD_LABELS.party_a[1]);
  if (!fields.tenantName.trim()) missing.push(PARTY_FIELD_LABELS.party_b[0]);
  if (!EMAIL_PATTERN.test(fields.tenantEmail)) missing.push(PARTY_FIELD_LABELS.party_b[1]);
  if (fields.rent == null) missing.push('月租金');
  if (!fields.startDate) missing.push('租期起日');
  if (!fields.endDate) missing.push('租期迄日');
  else if (fields.startDate && fields.endDate < fields.startDate) {
    missing.push('租期迄日（不得早於起日）');
  }
  return [...missing, ...leaseNoticeMissing(fields), ...statusAnnexMissing(fields)];
}

/**
 * 公告與法律的檢查（#1335）：
 * - 押金與租期的限制，不分範本版本（和包租、轉租同一組）。
 *   押金不得逾二個月之租金總額，是租賃住宅市場發展及管理條例第 7 條第 1 項的明文規定，所以不照 ADR-0005 保留舊版的檢查。
 *   租期不得少於三十日，是公告的規定（住宅租賃第三點、住宅包租第二點、住宅轉租第三點）。同條例第 4 條另把租期未達三十日的租賃住宅排除在該條例之外。
 *   平台決定的是不分範本版本都檢查（ADR-0005 的例外）。
 * - 租金必須是正數、押金必須填（沒有押金時填 0）而且不得為負，兩者都必須是整數，只有範本 v7 起才檢查（#1492）。
 * - 公告要雙方選的項目，只有範本 v7 起才檢查。v6 以下的條文不印這些項目。順序照公告的點次：
 *   第二點的租賃標的（#1337），第四、六、七點的租金支付、費用與稅費（#1336），第十點以後的雙方約定事項（#1335），第二十三點的當事人地址與電話（#1337）。
 *   第二十點的通知沒有自己的欄位：郵寄用第二十三點的通訊地址，電子郵件與簡訊用契約上本來就有的 Email 與聯絡電話（#1337）。
 * - 附件一與附件三（#1338）也只有範本 v7 起才檢查：附件一沒填完的項目，附件三的修繕聯絡方式與已列的項目。附件三沒有任何一列不算缺漏。
 */
function leaseNoticeMissing(fields: LeaseContractFields): string[] {
  if (!usesLeaseNotice(fields)) return noticeLimitIssues(fields);
  const payment = paymentTermIssues(
    {
      payDay: fields.payDay,
      paymentTerms: paymentTermsWithAnnexFees(fields.paymentTerms, fields.conditionAnnex, fields.premises),
      notarized: fields.leaseTerms?.notarization === 'agreed',
      hasParking: fields.premises?.hasParking,
    },
    LEASE_PAYMENT_PROFILE,
  );
  return [
    ...rentDepositIssues('lease', fields),
    ...noticeLimitIssues(fields),
    ...premisesIssues(fields),
    ...payment,
    ...leaseNoticeTermIssues(fields.leaseTerms),
    ...partyContactIssues(fields),
    ...conditionAnnexIssues(fields.conditionAnnex, 'lease'),
    ...tenantRepairAnnexIssues(fields.tenantRepairAnnex, contractEquipmentAnnex(fields)),
  ];
}

/** 轉租案件的租賃合約必附現況確認附件（MIL-71），附件沒填完時列入缺漏。其他組合不檢查。 */
function statusAnnexMissing(fields: LeaseContractFields): string[] {
  return statusAnnexRequired(fields.routing, 'lease') ? statusAnnexIssues(fields.statusAnnex) : [];
}

/** 送簽前伺服器端的必填欄位檢核。標籤與 wizard 的檢核不同，維持原本的回應文字。 */
export function leaseMissingFieldsForSend(f: LeaseContractFields): string[] {
  const missing: string[] = [];
  if (!f.landlordName.trim()) missing.push(PARTY_FIELD_LABELS.party_a[0]);
  if (!EMAIL_PATTERN.test(f.landlordEmail)) missing.push(PARTY_FIELD_LABELS.party_a[1]);
  if (!f.tenantName.trim()) missing.push(PARTY_FIELD_LABELS.party_b[0]);
  if (!EMAIL_PATTERN.test(f.tenantEmail)) missing.push(PARTY_FIELD_LABELS.party_b[1]);
  if (!f.startDate || !f.endDate) missing.push('租期起迄');
  // 迄日早於起日（#1475）：續約草稿存檔時起日會被改回上一份迄日的次日，送出的迄日可能因此早於起日。標籤和第②步的檢核相同
  else if (f.endDate < f.startDate) missing.push('租期迄日（不得早於起日）');
  if (f.rent == null) missing.push('租金');
  return [...missing, ...leaseNoticeMissing(f), ...statusAnnexMissing(f)];
}

export const leaseDefinition: ContractTypeDefinition<LeaseContractFields> = {
  type: 'lease',
  documentName: documentNameOf('lease'),
  labels: LABELS,
  templates: TEMPLATES.lease,
  optionalClauses: OPTIONAL_CLAUSE_LIBRARIES.lease,

  party(fields: LeasePartyFields, role): PartyIdentity {
    return role === 'party_a'
      ? { name: fields.landlordName, email: fields.landlordEmail }
      : { name: fields.tenantName, email: fields.tenantEmail };
  },

  withParty(fields, role, person) {
    return role === 'party_a'
      ? { ...fields, landlordName: person.name, landlordEmail: person.email }
      : { ...fields, tenantName: person.name, tenantEmail: person.email };
  },

  partyFieldLabels: (role) => PARTY_FIELD_LABELS[role],
  missingFields: leaseMissingFields,
  missingFieldsForSend: leaseMissingFieldsForSend,
  sendSupported: true,
  requiresProperty: true,

  // 從物件建立草稿：物件資料在此帶入成快照，之後與物件脫鉤（見 docs/domain-model.md）；
  // 範本版本也在此綁定，選用條款在 wizard 第①步勾選後才寫進快照（ADR-0005）
  initialFields: (input: InitialFieldsInput) => initialLeaseFields(input, input.template),

  listSummary(fields): ContractListSummary {
    return {
      propertyName: fields.propertyName || null,
      rent: fields.rent,
      partyB: { name: fields.tenantName, email: fields.tenantEmail },
      period: fields.startDate && fields.endDate ? [fields.startDate, fields.endDate] : null,
    };
  },
};

/**
 * 建立草稿的欄位。新草稿綁的版本由 template-registry 的 NEW_DRAFT_VERSION_CAP 決定（#1335：新的簽約頁串接前仍綁 v6）；打開上限時 clause-library 的 DEFAULT_TEMPLATE 要一起改；
 * `template` 給開發與測試環境指定還沒開放的版本（contracts/unopened-template.ts）。v7 起每月付款日不預填（#1336）：公告第四點的繳款時間要雙方約定，沒選過的不印成約定。
 */
export function initialLeaseFields({ property, equipmentAnnex, routing }: InitialFieldsInput, template: ContractTemplate | undefined = currentTemplate('lease') ?? undefined): LeaseContractFields {
  if (!property) throw new Error('租賃合約需要物件');
  const binding = bindTemplate([], { template });
  return {
    ...(routing ? { routing } : {}),
    landlordName: '',
    landlordEmail: '',
    tenantName: '',
    tenantEmail: '',
    propertyName: property.name,
    propertyAddress: property.address,
    propertyType: property.type,
    propertySize: property.size,
    // 專有部分建號從物件的建號資料帶入（#1337）；舊物件沒有建號資料時沒有這個鍵，送簽前列為缺漏，草稿上得手填
    ...(anchorKeyText(property.anchor) ? { propertyBuildingNo: anchorKeyText(property.anchor) as string } : {}),
    // 設備附件（ADR-0008）：由租賃單位裡的動產帶入，修繕責任預設出租人，之後逐約調整
    equipmentAnnex: equipmentAnnex ?? [],
    rent: property.default_rent,
    deposit: property.default_rent != null ? property.default_rent * 2 : null,
    startDate: '',
    endDate: '',
    payDay: usesLeaseNotice(binding) ? null : PREFILLED_PAY_DAY,
    extra: '',
    ...binding,
  };
}

/** 第②步表單真正編輯的欄位；日期在 UI 端轉成 YYYY-MM-DD 字串後才進來。 */
export type EditableFieldValues = Partial<
  Pick<
    LeaseContractFields,
    | 'landlordName'
    | 'landlordEmail'
    | 'tenantName'
    | 'tenantEmail'
    | 'rent'
    | 'deposit'
    | 'startDate'
    | 'endDate'
    | 'payDay'
    | 'extra'
  >
>;

/**
 * 把第②步表單的值併回草稿欄位快照。
 * 底稿是草稿當下的完整欄位：物件快照、範本綁定與第①步勾選的條款快照都原樣留著，
 * 只有表單管的那幾個欄位被覆蓋；沒填的正規化成空字串或 null，不讓 undefined 進資料庫。
 */
export function mergeEditableFields<F extends LeaseTermsFields>(base: F, values: EditableFieldValues): F {
  return {
    ...base,
    landlordName: values.landlordName ?? '',
    landlordEmail: values.landlordEmail ?? '',
    tenantName: values.tenantName ?? '',
    tenantEmail: values.tenantEmail ?? '',
    rent: values.rent ?? null,
    deposit: values.deposit ?? null,
    startDate: values.startDate ?? '',
    endDate: values.endDate ?? '',
    payDay: values.payDay ?? null,
    extra: values.extra ?? '',
  };
}

/**
 * 草稿升版重建（ADR-0005）：綁上平台最新範本版本、已勾條款重取最新條文。
 * 由 v6 以下升到 v7 以上時，每月繳款日還是預填值的清空，由雙方重新約定（#1492）：v7 會把它印成約定，而沒選過的不印成約定。其他日期是使用者改過的，保留。
 * 回傳新物件，原草稿欄位不被就地改寫。
 */
export function upgradeDraftFields(
  fields: LeaseContractFields,
  options: { template?: ContractTemplate; library?: readonly OptionalClause[] } = {},
): LeaseContractFields {
  const upgraded = { ...fields, ...upgradedTemplateBinding(fields, { template: currentTemplate('lease') ?? undefined, ...options }) };
  const prefilled = !usesLeaseNotice(fields) && usesLeaseNotice(upgraded) && fields.payDay === PREFILLED_PAY_DAY;
  return prefilled ? { ...upgraded, payDay: null } : upgraded;
}
