// 包租合約與轉租合約的共用定義（MIL-199、ADR-0030 決議 6）。
// 兩種合約的欄位都是租賃類共用欄位（`LeaseTermsFields`）加上自己的選項，當事人取值、清單摘要與建立草稿的做法與租賃合約相同，
// 差別是範本、稱謂、分流條件快照、公告規定的檢核（租期不得少於三十日、押金不得超過二個月租金），
// 與現況確認附件（只有轉租合約）。各自的定義在 master-lease.ts 與 sublease.ts。

import { bindTemplate } from '../clause-library';
import { depositWithinLimit, leaseTermDays, MIN_LEASE_TERM_DAYS } from '../lease-family-terms';
import { TERMS, type ContractType } from '../labels';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { leaseFamilyContactIssues } from '../lease-party-contact/lease-family';
import { partyContactProfileOf } from '../lease-party-contact/terms';
import { leaseNoticeTermIssues, noticeTermsProfileOf } from '../lease-notice/terms';
import { paymentTermsWithAnnexFees } from '../lease-payment-terms/annex-fees';
import { rentDepositIssues } from '../lease-payment-terms/rent-deposit';
import { paymentTermIssues, paymentTermsProfileOf, PREFILLED_PAY_DAY } from '../lease-payment-terms/terms';
import { premisesIssues, premisesProfileOf } from '../lease-premises/terms';
import { anchorKeyText } from '../properties/anchor-display';
import { currentTemplate } from '../template-registry';
import type { ContractPartyRole, LeaseFamilyTerms, LeasePremisesFields, LeaseTermsFields, MasterLeaseContractFields, SubleaseContractFields, TemplateBinding } from '../types';
import { routingSnapshotFor } from './case-kind';
import type { ContractListSummary, InitialFieldsInput, PartyIdentity } from './types';

const EMAIL_PATTERN = /.+@.+\..+/;

export type LeaseFamilyNewType = Extract<ContractType, 'master_lease' | 'sublease'>;

/** 租期的公告限制：不得少於三十日（住宅租賃第三點、住宅包租第二點、住宅轉租第三點）。起迄沒填完或順序顛倒由其他檢核處理，這裡回 false。 */
export function termTooShort(startDate: string, endDate: string): boolean {
  const days = leaseTermDays(startDate, endDate);
  return days !== null && days < MIN_LEASE_TERM_DAYS;
}

/**
 * 公告限制的檢查：租期不得少於三十日、押金最高不得超過二個月租金。住宅租賃（不分範本版本，#1335）、包租與轉租用同一組。
 * 租期沒填完或順序顛倒時不判租期（由必填檢核處理）；租金或押金沒填時不判押金。
 */
export function noticeLimitIssues(f: Pick<LeaseTermsFields, 'startDate' | 'endDate' | 'rent' | 'deposit'>): string[] {
  const issues: string[] = [];
  if (f.startDate && f.endDate && termTooShort(f.startDate, f.endDate)) issues.push('租期（不得少於三十日）');
  if (!depositWithinLimit(f.rent, f.deposit)) issues.push('押金（最高不得超過二個月租金）');
  return issues;
}

/**
 * 兩方當事人與租金、押金、租期的必填檢核，標籤由呼叫端給（包租合約與轉租合約的稱謂不同）。
 * 公告限制一併檢核：租期不得少於三十日，押金最高不得超過二個月租金。
 * 由雙方約定的版本另檢查租金是正數、押金有填（#1492）。
 */
export function leaseFamilyMissingFields(
  type: LeaseFamilyNewType,
  f: LeaseTermsFields,
  labels: { partyA: readonly [string, string]; partyB: readonly [string, string] },
): string[] {
  const missing: string[] = [];
  if (!f.landlordName.trim()) missing.push(labels.partyA[0]);
  if (!EMAIL_PATTERN.test(f.landlordEmail)) missing.push(labels.partyA[1]);
  if (!f.tenantName.trim()) missing.push(labels.partyB[0]);
  if (!EMAIL_PATTERN.test(f.tenantEmail)) missing.push(labels.partyB[1]);
  if (f.rent == null) missing.push('月租金');
  if (!f.startDate) missing.push('租期起日');
  if (!f.endDate) missing.push('租期迄日');
  else if (f.startDate && f.endDate < f.startDate) missing.push('租期迄日（不得早於起日）');
  missing.push(...rentDepositIssues(type, f), ...noticeLimitIssues(f));
  return missing;
}

/** 送簽前的缺漏標籤：包租業的代表人姓名（#1287）。 */
export const OPERATOR_REPRESENTATIVE_LABEL = `${TERMS.masterLessor}代表人姓名`;

/**
 * 包租業（轉租的甲方、包租的乙方）的代表人姓名沒填時回缺漏標籤。
 * 轉租應記載事項第二十四點（二）與住宅包租契約應約定及不得約定事項第二十三點（二）要求記載代表人姓名，契約的當事人基本資料條印這一項。
 * 登錄沒有代表人的資料，由業者在草稿填（和委託管理的受託人代表人姓名相同，management-notice-fields.ts）。只在送簽前檢查，建約精靈沒有這一欄。
 */
export function operatorRepresentativeIssues(f: { terms?: LeaseFamilyTerms }, side: 'partyA' | 'partyB'): string[] {
  return f.terms?.[side]?.representative?.trim() ? [] : [OPERATOR_REPRESENTATIVE_LABEL];
}

/**
 * 租賃標的還沒填的項目（#1317，包租公告第一點、轉租公告第二點）。必填集合與名稱和住宅租賃契約相同。
 * 包租 v5 以下、轉租 v4 以下的合約沒有這些欄位，回空陣列。
 */
export function leaseFamilyPremisesIssues(type: LeaseFamilyNewType, f: MasterLeaseContractFields | SubleaseContractFields): string[] {
  return premisesProfileOf(type, f) ? premisesIssues(f) : [];
}

/**
 * 當事人與管理人員的地址、電話與信箱還沒填的項目（#1317，包租公告第二十三點、轉租公告第二十四點）。
 * 包租業的代表人姓名（operatorRepresentativeIssues）與轉租承租人的通訊地址（sublease.ts）由既有的檢查列，這裡不重複。
 * 包租 v5 以下、轉租 v4 以下的合約不檢查，回空陣列。
 */
export function leaseFamilyPartyIssues(type: LeaseFamilyNewType, f: MasterLeaseContractFields | SubleaseContractFields): string[] {
  return partyContactProfileOf(type, f) ? leaseFamilyContactIssues(type, f.terms) : [];
}

/**
 * 租金支付、費用負擔與雙方約定事項還沒選的項目（#1316），順序照公告的點次。
 * 包租 v5 以下、轉租 v4 以下的條文不用這些欄位，回空陣列。
 */
export function agreedTermIssues(type: LeaseFamilyNewType, f: MasterLeaseContractFields | SubleaseContractFields): string[] {
  const payment = paymentTermsProfileOf(type);
  const notice = noticeTermsProfileOf(type);
  if (!usesAgreedTerms(type, f) || !payment || !notice) return [];
  return [
    ...paymentTermIssues({ payDay: f.payDay, paymentTerms: paymentTermsWithAnnexFees(f.paymentTerms, f.conditionAnnex, f.premises), notarized: f.leaseTerms?.notarization === 'agreed', hasParking: f.premises?.hasParking }, payment),
    ...leaseNoticeTermIssues(f.leaseTerms, notice),
  ];
}

export function leaseFamilyParty(fields: LeaseTermsFields, role: ContractPartyRole): PartyIdentity {
  return role === 'party_a'
    ? { name: fields.landlordName, email: fields.landlordEmail }
    : { name: fields.tenantName, email: fields.tenantEmail };
}

export function leaseFamilyWithParty<F extends LeaseTermsFields>(fields: F, role: ContractPartyRole, person: PartyIdentity): F {
  return role === 'party_a'
    ? { ...fields, landlordName: person.name, landlordEmail: person.email }
    : { ...fields, tenantName: person.name, tenantEmail: person.email };
}

export function leaseFamilyListSummary(fields: LeaseTermsFields): ContractListSummary {
  return {
    propertyName: fields.propertyName || null,
    rent: fields.rent,
    partyB: { name: fields.tenantName, email: fields.tenantEmail },
    period: fields.startDate && fields.endDate ? [fields.startDate, fields.endDate] : null,
  };
}

/**
 * 從物件建立草稿：物件資料帶入成快照，之後與物件脫鉤；範本綁定該類型最新的版本，沒有選用條款。
 * 設備附件由租賃單位裡的動產帶入，條文把它列在租賃標的。分流條件快照由合約類型決定，只有「是否有經紀業者居間」取自輸入。
 */
export function leaseFamilyInitialFields(type: LeaseFamilyNewType, { property, equipmentAnnex, routing, template = currentTemplate(type) ?? undefined }: InitialFieldsInput): LeaseTermsFields & LeasePremisesFields {
  if (!property) throw new Error(type === 'master_lease' ? '包租合約需要物件' : '轉租合約需要物件');
  const binding: TemplateBinding = template ? bindTemplate([], { template, library: [] }) : {};
  // 專有部分建號從物件的建號資料帶入（#1317，和住宅租賃契約相同）。舊物件沒有建號資料時沒有這個鍵，送簽前列為缺漏，草稿上得手填
  const buildingNo = premisesProfileOf(type, binding) ? anchorKeyText(property.anchor) : null;
  return {
    routing: routingSnapshotFor(type, routing?.brokerMediated === true),
    landlordName: '',
    landlordEmail: '',
    tenantName: '',
    tenantEmail: '',
    propertyName: property.name,
    propertyAddress: property.address,
    propertyType: property.type,
    propertySize: property.size,
    ...(buildingNo ? { propertyBuildingNo: buildingNo } : {}),
    equipmentAnnex: equipmentAnnex ?? [],
    rent: property.default_rent,
    deposit: property.default_rent != null ? property.default_rent * 2 : null,
    startDate: '',
    endDate: '',
    // 由雙方約定的版本不預填：預填的日期會被當成雙方已經約定（#1316）
    payDay: usesAgreedTerms(type, binding) ? null : PREFILLED_PAY_DAY,
    extra: '',
    ...binding,
  };
}
