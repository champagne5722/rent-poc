// 附件二「出租人同意轉租範圍、租賃期間及終止租約事由確認書」（#862、ADR-0112 決議 5）。
//
// 依內政部「住宅包租契約書範本」附件二撰寫（108 年 2 月 23 日內授中辦地字第 1080260815 號函，PDF 第 14、15 頁）。
// 它是獨立的簽署文件，只有出租人簽章。轉租時交給次承租人（條例第 29 條第 2 項），所以不含包租契約的租金。
// 只有純函式，沒有 fs，client 端也能引用。PDF 在 pdf.ts。

import { SUBLEASE_CONSENT_TEMPLATE } from '../clause-library';
import { items } from '../lease-family-clauses';
import { resolveLeaseFamilyTerms } from '../lease-family-terms';
import { LESSOR_TERMINATION_REASONS, OPERATOR_TERMINATION_REASONS } from '../master-lease-clauses';
import { box, fill, rocDate } from '../official-forms';
import { isCalendarDate } from '../review-period';
import type { MasterLeaseContractFields } from '../types';
import type { SubleaseConsent, SubleaseConsentUnit } from './types';

export type { SubleaseConsent, SubleaseConsentUnit } from './types';

const TEMPLATE_BINDING = {
  templateId: SUBLEASE_CONSENT_TEMPLATE.id,
  templateVersion: SUBLEASE_CONSENT_TEMPLATE.version,
};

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
  if (resolveLeaseFamilyTerms(fields.terms).earlyTermination === 'allowed') {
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
  const terms = resolveLeaseFamilyTerms(fields.terms);
  return {
    ...TEMPLATE_BINDING,
    lessorName: fields.landlordName,
    operatorName: fields.tenantName,
    masterLeaseContractDate,
    units: [
      {
        address: fields.propertyAddress,
        scope: terms.scope,
        partLocation: terms.scope === 'part' ? terms.scopeNote : '',
        startDate: fields.startDate,
        endDate: fields.endDate,
        // 包租契約第十六條、第十七條一律有提前終止的約定
        earlyTermination: true,
      },
    ],
    terminationReasons: terminationReasonsOf(fields),
  };
}

export interface SubleaseConsentDocument {
  number: string;
  title: string;
  body: string;
  addressee: readonly [string, string];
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
  return {
    number: '附件二',
    title: SUBLEASE_CONSENT_TEMPLATE.name,
    body: `出租人${fill(consent.lessorName)}將後列住宅出租予包租業${fill(consent.operatorName)}，並於民國${rocDate(
      consent.masterLeaseContractDate,
    )}簽訂住宅包租契約書在案，茲同意包租業得於租賃期間將住宅轉租，但包租業應於簽訂轉租契約三十日內，將轉租範圍、期間、次承租人之姓名及其通訊地址等相關資料告知本人。本人同意轉租範圍及租賃相關事項如附明細表。`,
    addressee: ['此致', '包租業'],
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
  if (!isCalendarDate(consent.masterLeaseContractDate)) issues.push('請填住宅包租契約書的立約日');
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
