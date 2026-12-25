// 住宅租賃契約書範本 v7 的第四、六、七條（#1336）：租金支付、費用與稅費。
//
// 文字照公告第四、六、七點，勾選框照公告印：選了的印實心方塊，沒選過的印空白方塊，不印成雙方已經約定。
// 選項、缺漏與存檔檢查是租賃類契約共用的（src/lib/lease-payment-terms/），這裡只有住宅租賃公告的文字。
// 和公告原文不同的地方登記在 deviations.ts（每期一個月、其他費用與其他稅費沒填印「無」）。
// 只有純函式與字串，client 端也能引用。

import { paymentTermsWithAnnexFees } from '../lease-payment-terms/annex-fees';
import { isValidPayDay, RENT_MONTHS_PER_PERIOD } from '../lease-payment-terms/terms';
import { paragraphs } from '../lease-family-clauses';
import { BLANK, box, fill, fillAmount } from '../official-forms';
import type { LeaseContractFields, LeaseFeePayer, LeasePaymentTerms, NotarizationFeePayer } from '../types';
import type { NoticeTitles } from './shared';

/** 說明欄：只有選了「其他」才印寫的內容。 */
export const noteIf = (chosen: boolean, note: string | undefined): string => (chosen ? fill(note) : BLANK);

/** 沒填時印「無」（主控的判斷：沒有約定時印「無」對承租人最清楚，也避免留白事後被補字）。 */
export const orNone = (note: string | undefined): string => (note && note.trim() ? note.trim() : '無');

/** 租金支付方式的三個框。住宅租賃、包租與轉租公告的這一段文字相同。 */
export function rentPaymentMethodText(t: LeasePaymentTerms): string {
  const m = t.rentPayment;
  const transfer = m === 'transfer';
  // 讀不到完整帳號的人，欄位裡只有遮罩（payee-account.ts），印遮罩
  const account = t.transferAccount ?? t.transferAccountMasked;
  return `租金支付方式：${box(m === 'cash')}現金繳付${box(transfer)}轉帳繳付：金融機構：${noteIf(transfer, t.transferBank)}，戶名：${noteIf(transfer, t.transferAccountName)}，帳號：${noteIf(
    transfer,
    account,
  )}。${box(m === 'other')}其他：${noteIf(m === 'other', t.rentPaymentOtherNote)}。`;
}

/** 第四點：租金、每期月數、繳款時間、不得調漲與支付方式。 */
export function rentPaymentClause(f: LeaseContractFields, { lessor, lessee }: NoticeTitles): string {
  const t = f.paymentTerms ?? {};
  return paragraphs(
    `${lessee}每月租金為新臺幣（下同）${fillAmount(f.rent)}元整，每期應繳納${RENT_MONTHS_PER_PERIOD}個月租金，並於${box(isValidPayDay(f.payDay))}每月${fill(isValidPayDay(f.payDay) ? f.payDay : undefined)}日□每期${BLANK}前支付，不得藉任何理由拖延或拒絕；${lessor}於租賃期間亦不得藉任何理由要求調漲租金。`,
    rentPaymentMethodText(t),
  );
}

/** 一項費用的三個框：由出租的一方負擔、由承租的一方負擔、其他。包租與轉租也用（lease-family-agreed-clauses.ts）。 */
export function payerLines(payer: LeaseFeePayer | undefined, note: string | undefined, { lessor, lessee }: NoticeTitles, withOther = true): string[] {
  const lines = [`${box(payer === 'party_a')}由${lessor}負擔。`, `${box(payer === 'party_b')}由${lessee}負擔。`];
  return withOther ? [...lines, `${box(payer === 'other')}其他：${noteIf(payer === 'other', note)}。`] : lines;
}

/** 公證費用由誰負擔的四個框。包租與轉租的公證費與公證代辦費也用。 */
export function notarizationPayerLines(payer: NotarizationFeePayer | undefined, note: string | undefined, { lessor, lessee }: NoticeTitles): string[] {
  return [
    `${box(payer === 'party_a')}由${lessor}負擔。`,
    `${box(payer === 'party_b')}由${lessee}負擔。`,
    `${box(payer === 'split')}由租賃雙方平均負擔。`,
    `${box(payer === 'other')}其他：${noteIf(payer === 'other', note)}。`,
  ];
}

/** 第六點：管理費、水費、電費、瓦斯費、網路費與其他費用。 */
export function feeClause(f: LeaseContractFields, titles: NoticeTitles): string {
  const { lessor, lessee } = titles;
  // 管理費金額沒在這裡填時，用附件一第 11 項的月繳金額（annex-fees.ts）
  const t = paymentTermsWithAnnexFees(f.paymentTerms, f.conditionAnnex, f.premises) ?? {};
  const tenantPaysManagement = t.managementFee === 'party_b';
  const tenantPaysElectricity = t.electricityFee === 'party_b';
  const [lessorLine, lesseeLine, otherLine] = payerLines(t.managementFee, t.managementFeeOtherNote, titles);
  return paragraphs(
    '租賃期間，使用租賃住宅所生之相關費用，依下列約定辦理：',
    '（一）管理費：',
    lessorLine,
    lesseeLine,
    // 主控的判斷：金額排在「由承租人負擔」之下，由出租人負擔時不印金額
    `租賃住宅每月${tenantPaysManagement ? fillAmount(t.managementFeeMonthly) : BLANK}元整。`,
    `停車位每月${tenantPaysManagement ? fillAmount(t.parkingFeeMonthly) : BLANK}元整。`,
    // 百分之十的上限照公告原文一律印：條文本身只約束由承租人負擔的情形，不印反而少了應記載事項
    `租賃期間因不可歸責於租賃雙方之事由，致本費用增加者，${lessee}就增加部分之金額，以負擔百分之十為限；如本費用減少者，${lessee}負擔減少後之金額。`,
    otherLine,
    '（二）水費：',
    ...payerLines(t.waterFee, t.waterFeeOtherNote, titles),
    '（三）電費：',
    // 住宅租賃公告的電費沒有「其他」
    ...payerLines(t.electricityFee, undefined, titles, false),
    `${box(tenantPaysElectricity && t.electricityBilling === 'per_kwh')}以用電度數計費者，每度電費不得超過該租賃標的電費單「當期每度平均電價」；如公共設施電費未向台灣電力股份有限公司申辦分攤併入租賃標的電費內者，${lessor}不得額外收取。`,
    `${box(tenantPaysElectricity && t.electricityBilling === 'per_period')}非以用電度數計費者，${lessor}所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。`,
    '（四）瓦斯費：',
    ...payerLines(t.gasFee, t.gasFeeOtherNote, titles),
    '（五）網路費：',
    ...payerLines(t.internetFee, t.internetFeeOtherNote, titles),
    `（六）其他費用及其支付方式：${orNone(t.otherFeesNote)}。`,
  );
}

/** 第七點：房屋稅與地價稅固定由出租人負擔（不得記載事項第五點），公證費只在雙方同意辦理公證時印。 */
export function taxClause(f: LeaseContractFields, titles: NoticeTitles): string {
  const t = f.paymentTerms ?? {};
  // 是否辦理公證是第二十一條的選項（#1335）。不辦理時，留著的公證費與負擔方式不印
  const notarized = f.leaseTerms?.notarization === 'agreed';
  const payer = notarized ? t.notarizationFeePayer : undefined;
  return paragraphs(
    '本契約有關稅費，依下列約定辦理：',
    `（一）租賃住宅之房屋稅、地價稅由${titles.lessor}負擔。`,
    `（二）本契約租賃雙方同意辦理公證者，其公證費${notarized ? fillAmount(t.notarizationFee) : BLANK}元整。`,
    ...notarizationPayerLines(payer, t.notarizationFeePayerOtherNote, titles),
    `（三）其他稅費及其支付方式：${orNone(t.otherTaxesNote)}。`,
  );
}
