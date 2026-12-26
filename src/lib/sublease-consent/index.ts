// 附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（#862、ADR-0112 決議 5）。
//
// 依內政部「住宅包租契約書範本」附件二撰寫（108 年 2 月 23 日內授中辦地字第 1080260815 號函，PDF 第 14、15 頁）。
// 它是獨立的簽署文件，只有出租人簽章。轉租時交給次承租人（條例第 29 條第 2 項），所以不含包租契約的租金。
// 只有純函式，沒有 fs，client 端也能引用。PDF 在 pdf.ts。

import { SUBLEASE_CONSENT_TEMPLATE, SUBLEASE_CONSENT_TEMPLATE_V1 } from '../clause-library';
import { printedPartyName } from '../contract-types/signatory';
import { items } from '../lease-family-clauses';
import { resolveLeaseFamilyTerms } from '../lease-family-terms';
import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { layoutDiagramCaption, layoutDiagramPageRequired } from '../lease-premises/layout-diagram-page';
import { leaseScopeOf, premisesPlaceOf } from '../lease-premises/scope';
import { LESSOR_TERMINATION_REASONS, OPERATOR_TERMINATION_REASONS } from '../master-lease-clauses';
import { ELECTRONIC_CONTRACT_DAY, contractDayText, confirmationLetterSigningDateLine, requiresContractDate, usesContractDateRule, type ContractDatePrint } from '../master-lease-annex/contract-date';
import { box, fill, rocDate, type OfficialDeviation } from '../official-forms';
import type { SigningMethod } from '../signing-module/provider';
import { isCalendarDate } from '../review-period';
import type { MasterLeaseContractFields } from '../types';
import type { SubleaseConsent, SubleaseConsentUnit } from './types';

export type { SubleaseConsent, SubleaseConsentUnit } from './types';

/** 範本 v1：由包租契約書範本 v4 以下帶出，印立約日。 */
const TEMPLATE_BINDING = {
  templateId: SUBLEASE_CONSENT_TEMPLATE_V1.id,
  templateVersion: SUBLEASE_CONSENT_TEMPLATE_V1.version,
};

/** 範本 v2（#1315）：由包租契約書範本 v5 帶出，簽約日依簽署方式。 */
const TEMPLATE_BINDING_V2 = {
  templateId: SUBLEASE_CONSENT_TEMPLATE.id,
  templateVersion: SUBLEASE_CONSENT_TEMPLATE.version,
};

/**
 * 附件二和官方原文不同的地方（#1315 起登記）。逐字比對的測試把官方原文換成這裡的文字。
 */
export const SUBLEASE_CONSENT_DEVIATIONS: readonly OfficialDeviation[] = [
  {
    where: '附件二本文（範本 v2，線上簽署）',
    official: '民國＿＿年＿＿月＿＿日',
    ours: ELECTRONIC_CONTRACT_DAY,
    reason: '#1315：線上簽署的簽約日是租賃雙方完成電子簽署之日（#845 主控的決定，包租公告第二十二點）。契約在送簽前就定稿，印不出那一天，所以寫成這一句。紙本簽署印契約書的立約日，和官方的填寫處相同。',
  },
  {
    where: '附件二簽署欄（範本 v2，線上簽署）',
    official: '中華民國＿年＿月＿日',
    ours: `中華民國　簽署日期以${ELECTRONIC_CONTRACT_DAY}（簽約日）為準`,
    reason: '#1315：和契約書同一個簽約日（contract-date.ts 的 confirmationLetterSigningDateLine）。',
  },
  {
    where: '附件二簽署欄（範本 v2，紙本簽署）',
    official: '中華民國＿年＿月＿日',
    ours: '中華民國（印契約書的立約日）',
    reason: '#1315：官方留空白由簽署人填寫。紙本簽署由業者填立約日，契約書與三份附件印同一天。',
  },
  {
    where: '附件二簽署欄（範本 v1）',
    official: '中華民國＿年＿月＿日',
    ours: '中華民國　簽署日期以電子簽署完成日為準',
    reason: '範本 v1（由包租契約書 v4 帶出）的線上簽署沿用附件三的日期句。紙本簽署印官方的空白日期。',
  },
];

function blankUnit(): SubleaseConsentUnit {
  return { address: '', scope: null, partLocation: '', startDate: '', endDate: '', earlyTermination: null };
}

/** 什麼都沒填的附件二，印出來就是官方的空白表單。 */
export function blankSubleaseConsent(): SubleaseConsent {
  return { ...TEMPLATE_BINDING, lessorName: '', operatorName: '', masterLeaseContractDate: null, units: [blankUnit()], terminationReasons: '' };
}

/** 包租契約約定的終止事由。次承租人看不到包租契約，所以逐款寫出來，不只寫條號。 */
function terminationReasonsOf(fields: MasterLeaseContractFields): string {
  const groups = [
    `出租人得提前終止租約之事由（住宅包租契約書第十六條第一項）：\n${items(LESSOR_TERMINATION_REASONS)}`,
    `包租業得提前終止租約之事由（住宅包租契約書第十七條第一項）：\n${items(OPERATOR_TERMINATION_REASONS)}`,
  ];
  // 包租契約書 v6 起，得否終止由雙方選，存在 leaseTerms（#1316）。v5 以下照舊讀 terms 與預設值
  const earlyTermination = usesAgreedTerms('master_lease', fields) ? fields.leaseTerms?.earlyTermination : resolveLeaseFamilyTerms(fields.terms).earlyTermination;
  if (earlyTermination === 'allowed') {
    groups.unshift('租賃雙方得於租賃期限屆滿前終止租約，並應至少於終止前一個月通知他方（住宅包租契約書第十三條）。');
  }
  return groups.join('\n');
}

/**
 * 由包租契約帶入附件二。只取這裡列出的欄位，租金、押金與聯絡資料不會帶過來。
 * @param masterLeaseContractDate 包租契約書上印的立約日（YYYY-MM-DD）。兩份文件同一個動作送簽（ADR-0112），
 *   所以傳送簽時已確定的日期，不傳簽署完成日。不是日期時拋出 RangeError。
 */
export function subleaseConsentFromMasterLease(
  fields: MasterLeaseContractFields,
  { masterLeaseContractDate }: { masterLeaseContractDate: string },
): SubleaseConsent {
  if (!isCalendarDate(masterLeaseContractDate)) throw new RangeError('產出附件二需要住宅包租契約書的立約日（YYYY-MM-DD）');
  return { ...TEMPLATE_BINDING, ...contentOf(fields), masterLeaseContractDate };
}

/** 由包租契約帶入的內容，不含範本與日期。 */
function contentOf(fields: MasterLeaseContractFields): Pick<SubleaseConsent, 'lessorName' | 'operatorName' | 'units' | 'layoutDiagram' | 'terminationReasons'> {
  // 同意轉租的範圍等於包租契約的租賃範圍。包租契約書 v6 起讀租賃標的（#1317），沒選時是 null，由檢查擋下；v5 以下沒填時照舊是全部
  const { scope, note } = leaseScopeOf('master_lease', fields);
  const resolved = scope ?? (usesAgreedTerms('master_lease', fields) ? null : resolveLeaseFamilyTerms(fields.terms).scope);
  return {
    lessorName: fields.landlordName,
    // 業者的名稱與契約本文、簽署欄相同（#1287）。舊資料印原本的欄位值，已送簽的契約不變（ADR-0006）
    operatorName: printedPartyName({ contract_type: 'master_lease', fields }, 'party_b'),
    units: [
      {
        address: premisesPlaceOf('master_lease', fields),
        scope: resolved,
        partLocation: resolved === 'part' ? (note ?? '') : '',
        startDate: fields.startDate,
        endDate: fields.endDate,
        // 包租契約第十六條、第十七條一律有提前終止的約定
        earlyTermination: true,
      },
    ],
    // 官方備註：同意轉租範圍如為一部者，應檢附該部分位置示意圖。有沒有這一頁和契約書同一個判斷
    ...(layoutDiagramPageRequired('master_lease', fields) ? { layoutDiagram: { id: fields.layoutDiagramId!, caption: layoutDiagramCaption(fields) } } : {}),
    terminationReasons: terminationReasonsOf(fields),
  };
}

/**
 * 由包租契約書帶出附件二，依契約書的範本版本與簽署方式（#1315）。立約日要填卻沒填時回 null。
 * - 範本 v4 以下：附件二範本 v1，印立約日（subleaseConsentFromMasterLease），簽署方式不影響內容。
 * - 範本 v5 起：附件二範本 v2。線上與還沒選簽署方式：不印日期；紙本：印立約日。
 */
export function subleaseConsentOfMasterLease(fields: MasterLeaseContractFields, signingMethod: SigningMethod | null): SubleaseConsent | null {
  const needsDate = requiresContractDate(fields, signingMethod);
  if (needsDate && !isCalendarDate(fields.contractDate)) return null;
  if (!usesContractDateRule(fields)) return subleaseConsentFromMasterLease(fields, { masterLeaseContractDate: fields.contractDate! });
  return {
    ...TEMPLATE_BINDING_V2,
    ...contentOf(fields),
    masterLeaseContractDate: needsDate ? fields.contractDate! : null,
    signingMethod: signingMethod === 'paper' ? 'paper' : 'online',
  };
}

/** 附件二印的簽約日。v1 沒有簽署方式，回 null：照舊印立約日。 */
function contractDatePrintOfConsent(consent: SubleaseConsent): ContractDatePrint | null {
  if (consent.signingMethod === 'online') return { kind: 'electronic' };
  if (consent.signingMethod === 'paper') return { kind: 'date', date: consent.masterLeaseContractDate };
  return null;
}

export interface SubleaseConsentDocument {
  number: string;
  title: string;
  body: string;
  addressee: readonly [string, string];
  /** 出租人簽署欄的日期句。只有範本 v2 才有（#1315）；沒有時依簽署方式印附件三同一句。 */
  signingDateLine?: string;
  scheduleTitle: string;
  columns: readonly string[];
  /** 明細表的列，欄位順序同 `columns`。 */
  rows: readonly (readonly string[])[];
  footnote: string;
  terminationReasons: string;
}

const PART_REMARK = '同意轉租範圍如為一部者，應檢附該部分位置示意圖';

function unitRow(unit: SubleaseConsentUnit, index: number): string[] {
  const remarks = [
    // 官方只在第一列印這一句
    index === 0 ? PART_REMARK : '',
    unit.scope === 'part' ? `位置說明：${fill(unit.partLocation)}` : '',
  ].filter((line) => line !== '');
  return [
    unit.address.trim() || '縣市＿鄉鎮市區＿街路＿段＿巷＿弄＿號＿樓＿',
    `${box(unit.scope === 'whole')}全部\n${box(unit.scope === 'part')}一部`,
    `民國${rocDate(unit.startDate)}起至民國${rocDate(unit.endDate)}止`,
    `${box(unit.earlyTermination === true)}有${box(unit.earlyTermination === false)}無\n${unit.earlyTermination === true ? '（事由見附註）' : '（若有，請註明）'}`,
    remarks.join('\n'),
  ];
}

/** 附件二的全部文字。欄位進、文字出。 */
export function renderSubleaseConsent(consent: SubleaseConsent): SubleaseConsentDocument {
  const print = contractDatePrintOfConsent(consent);
  return {
    number: '附件二',
    title: SUBLEASE_CONSENT_TEMPLATE.name,
    body: `出租人${fill(consent.lessorName)}將後列住宅出租予包租業${fill(consent.operatorName)}，並於${
      print ? contractDayText(print) : `民國${rocDate(consent.masterLeaseContractDate)}`
    }簽訂住宅包租契約書在案，茲同意包租業得於租賃期間將住宅轉租，但包租業應於簽訂轉租契約三十日內，將轉租範圍、期間、次承租人之姓名及其通訊地址等相關資料告知本人。本人同意轉租範圍及租賃相關事項如附明細表。`,
    addressee: ['此致', '包租業'],
    ...(print ? { signingDateLine: confirmationLetterSigningDateLine(print) } : {}),
    scheduleTitle: '出租人同意轉租範圍、租賃期間及終止租約事由明細表（請逐戶填載）',
    columns: ['租賃住宅標的', '轉租之範圍', '租賃起迄期間', '有無提前終止租約之約定', '備註'],
    rows: consent.units.map(unitRow),
    footnote: '附註：本住宅包租契約於租賃期間，如有提前終止租約之約定者，其提前終止租約之事由如下：',
    terminationReasons: consent.terminationReasons.trim(),
  };
}

/** 缺漏與不合理的說明。沒有問題回空陣列。 */
export function subleaseConsentIssues(consent: SubleaseConsent): string[] {
  const issues: string[] = [];
  if (consent.lessorName.trim() === '') issues.push('請填出租人姓名');
  if (consent.operatorName.trim() === '') issues.push('請填包租業名稱');
  // 範本 v2 的線上簽署不印日期（#1315）
  if (consent.signingMethod !== 'online' && !isCalendarDate(consent.masterLeaseContractDate)) issues.push('請填住宅包租契約書的立約日');
  if (consent.units.length === 0) issues.push('請至少填一戶租賃住宅標的');
  consent.units.forEach((unit, index) => {
    const at = `第 ${index + 1} 戶`;
    if (unit.address.trim() === '') issues.push(`${at}請填租賃住宅標的`);
    if (unit.scope === null) issues.push(`${at}請選轉租範圍`);
    if (unit.scope === 'part' && unit.partLocation.trim() === '') issues.push(`${at}是一部轉租，請填轉租部分的位置說明`);
    if (!isCalendarDate(unit.startDate) || !isCalendarDate(unit.endDate)) issues.push(`${at}請填租賃起迄期間`);
    else if (unit.endDate < unit.startDate) issues.push(`${at}的租賃迄日不得早於起日`);
    if (unit.earlyTermination === null) issues.push(`${at}請選有無提前終止租約之約定`);
  });
  if (consent.units.some((unit) => unit.earlyTermination === true) && consent.terminationReasons.trim() === '') {
    issues.push('有提前終止租約之約定，請填提前終止租約之事由');
  }
  return issues;
}
