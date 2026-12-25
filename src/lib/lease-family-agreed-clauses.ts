// 包租契約書 v6 與轉租契約書 v5 由雙方選的條文（#1316）：租金支付、費用負擔、公證費用與雙方約定事項；以及當事人與管理人員的基本資料（#1317）。
//
// 文字照各自的公告，勾選框照公告印：選了的印實心方塊，沒選的印空白方塊，不印成雙方已經約定。
// 選項、缺漏與存檔檢查在 lease-payment-terms/ 與 lease-notice/terms.ts，這裡只有公告的文字。
// 和公告原文不同的地方登記在 lease-family-deviations.ts。更早的範本版本不用這個檔（lease-notice/agreed-terms.ts）。
// 只有純函式與字串，client 端也能引用。

import { items, paragraphs } from './lease-family-clauses';
import { notarizationPayerLines, orNone, payerLines, rentPaymentMethodText } from './lease-notice/payment-clauses';
import { enforcementItems, type NoticeTitles } from './lease-notice/shared';
import { paymentTermsWithAnnexFees } from './lease-payment-terms/annex-fees';
import { isValidPayDay, RENT_MONTHS_PER_PERIOD } from './lease-payment-terms/terms';
import { BLANK, box, fill, fillAmount } from './official-forms';
import type { LeaseNoticeTerms, LeasePartyContact, LeasePaymentTerms, MasterLeaseContractFields, NotarizationFeePayer, SubleaseContractFields } from './types';

type AgreedFields = MasterLeaseContractFields | SubleaseContractFields;

/** 勾選框後面沒有冒號的「其他」：選了才印冒號與說明。 */
const otherText = (chosen: boolean, note: string | undefined): string => `${box(chosen)}其他${chosen ? `：${fill(note)}` : BLANK}`;

/** 同意與不同意兩個框。 */
const consentText = (value: 'allowed' | 'not_allowed' | undefined): string => `${box(value === 'allowed')}同意${box(value === 'not_allowed')}不同意`;

/** 租金、每期月數、繳款日與支付方式（包租第三點、轉租第四點）。`tail` 是「不得藉任何理由拖延或拒絕」之後的文字。 */
export function rentParagraphs(f: AgreedFields, { lessee }: NoticeTitles, tail = '。'): string {
  const payDay = isValidPayDay(f.payDay) ? f.payDay : undefined;
  return paragraphs(
    `${lessee}每月租金為新臺幣（下同）${fillAmount(f.rent)}元整，每期應繳納${RENT_MONTHS_PER_PERIOD}個月租金，並於每${box(payDay !== undefined)}月□期${fill(payDay)}日前支付，不得藉任何理由拖延或拒絕${tail}`,
    rentPaymentMethodText(f.paymentTerms ?? {}),
  );
}

/** 費用條文的款，包租與轉租不同的地方：前言、管理費的上限文字與電費。 */
interface FeeWording {
  intro: string;
  /** 轉租公告：管理費增加時承租人負擔的上限。 */
  managementLimit?: string;
  electricity: (t: LeasePaymentTerms) => string[];
}

function feeParagraphs(f: AgreedFields, titles: NoticeTitles, wording: FeeWording): string {
  // 管理費金額沒在這裡填時，用附件一第 11 項的月繳金額（annex-fees.ts）。租賃標的沒有車位時不印停車位金額（#1317）
  const t = paymentTermsWithAnnexFees(f.paymentTerms, f.conditionAnnex, f.premises ?? {}) ?? {};
  // 金額排在「由承租的一方負擔」之下，由出租的一方負擔時不印金額（和住宅租賃契約書相同）
  const lesseePays = t.managementFee === 'party_b';
  const [lessorLine, lesseeLine, otherLine] = payerLines(t.managementFee, t.managementFeeOtherNote, titles);
  return paragraphs(
    wording.intro,
    '（一）管理費：',
    lessorLine,
    lesseeLine,
    `租賃住宅每月${lesseePays ? fillAmount(t.managementFeeMonthly) : BLANK}元整。`,
    `停車位每月${lesseePays ? fillAmount(t.parkingFeeMonthly) : BLANK}元整。`,
    ...(wording.managementLimit ? [wording.managementLimit] : []),
    otherLine,
    '（二）水費：',
    ...payerLines(t.waterFee, t.waterFeeOtherNote, titles),
    '（三）電費：',
    ...wording.electricity(t),
    '（四）瓦斯費：',
    ...payerLines(t.gasFee, t.gasFeeOtherNote, titles),
    '（五）網路費：',
    ...payerLines(t.internetFee, t.internetFeeOtherNote, titles),
    `（六）其他費用及其支付方式：${orNone(t.otherFeesNote)}。`,
  );
}

/** 包租第五點。電費有「其他」，沒有計費方式。 */
export const masterLeaseFeeParagraphs = (f: MasterLeaseContractFields, titles: NoticeTitles): string =>
  feeParagraphs(f, titles, {
    intro: '租賃期間，使用租賃住宅所生之相關費用如下：',
    electricity: (t) => payerLines(t.electricityFee, t.electricityFeeOtherNote, titles),
  });

/** 轉租第六點。電費沒有「其他」，由承租人負擔時選計費方式。 */
export const subleaseFeeParagraphs = (f: SubleaseContractFields, titles: NoticeTitles): string =>
  feeParagraphs(f, titles, {
    intro: '租賃期間，使用租賃住宅所生之相關費用：',
    managementLimit: `租賃期間因不可歸責於雙方當事人之事由，致本費用增加者，${titles.lessee}就增加部分之金額，以負擔百分之十為限；如本費用減少者，${titles.lessee}負擔減少後之金額。`,
    electricity: (t) => {
      const billing = t.electricityFee === 'party_b' ? t.electricityBilling : undefined;
      return [
        ...payerLines(t.electricityFee, undefined, titles, false),
        `${box(billing === 'per_kwh')}以用電度數計費者，每度電費不得超過該租賃標的電費單「當期每度平均電價」；如公共設施電費未向台灣電力股份有限公司申辦分攤併入租賃標的電費內者，${titles.lessor}不得額外收取。`,
        `${box(billing === 'per_period')}非以用電度數計費者，${titles.lessor}所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。`,
      ];
    },
  });

/** 一項公證費用：金額與四個負擔的框。不辦理公證時，留著的金額與負擔不印。 */
function notarizationFeeLines(name: string, notarized: boolean, fee: { amount?: number | null; payer?: NotarizationFeePayer; note?: string }, titles: NoticeTitles): string {
  return paragraphs(
    `${name}${notarized ? fillAmount(fee.amount) : BLANK}元整。`,
    ...notarizationPayerLines(notarized ? fee.payer : undefined, fee.note, titles),
  );
}

/** 稅費（包租第六點、轉租第七點）。`fixed` 是公告固定的兩款，兩份公告不同。 */
export function taxParagraphs(f: AgreedFields, titles: NoticeTitles, fixed: readonly [string, string]): string {
  const t = f.paymentTerms ?? {};
  const notarized = f.leaseTerms?.notarization === 'agreed';
  return paragraphs(
    '本契約有關稅費，依下列約定辦理：',
    items([...fixed, `其他稅費及其支付方式：${orNone(t.otherTaxesNote)}。`]),
    '本契約租賃雙方同意辦理公證者，其有關費用依下列約定辦理：',
    items([
      notarizationFeeLines('公證費', notarized, { amount: t.notarizationFee, payer: t.notarizationFeePayer, note: t.notarizationFeePayerOtherNote }, titles),
      notarizationFeeLines('公證代辦費', notarized, { amount: t.notarizationAgentFee, payer: t.notarizationAgentFeePayer, note: t.notarizationAgentFeePayerOtherNote }, titles),
    ]),
  );
}

/** 包租第七點第二項：是否同意以出借或轉租以外的方式供他人居住使用。 */
export const otherUseParagraph = (t: LeaseNoticeTerms, { lessor, lessee }: NoticeTitles): string =>
  `${lessor}${consentText(t.otherUse)}${lessee}將本租賃住宅以出借或轉租以外之其他方式供他人居住使用。`;

/** 裝修後的返還方式（包租第九點第五項、轉租第十點第三項）。 */
export const restoreParagraph = (t: LeaseNoticeTerms, lead: string, { lessee }: NoticeTitles): string =>
  `${lead}，${lessee}返還租賃住宅時，${box(t.restoreOnReturn === 'restore')}應負責回復原狀${box(t.restoreOnReturn === 'as_is')}現況返還${otherText(t.restoreOnReturn === 'other', t.restoreOtherNote)}。`;

/** 包租第九點：室內裝修。不同意時，留著的費用負擔與返還方式不印。 */
export function masterLeaseRenovationParagraphs(terms: LeaseNoticeTerms, titles: NoticeTitles): string {
  const { lessor, lessee } = titles;
  const agreed: LeaseNoticeTerms = terms.renovation === 'allowed' ? terms : {};
  const cost = agreed.renovationCostPayer;
  return paragraphs(
    `${lessor}${consentText(terms.renovation)}${lessee}將本租賃住宅之全部或一部分進行室內裝修。`,
    `前項經${lessor}同意室內裝修者，${lessee}應依相關法令規定辦理，且不得損害原有建築結構之安全。`,
    `第一項室內裝修所需費用，由${box(cost === 'party_a')}${lessor}${box(cost === 'party_b')}${lessee}負擔或${otherText(cost === 'other', agreed.renovationCostOtherNote)}。`,
    `${lessee}經${lessor}同意裝修者，其裝修增設部分若有損壞，由${lessee}負責修繕並負擔費用。`,
    restoreParagraph(agreed, '第二項情形', titles),
  );
}

/** 期限屆滿前得否終止租約的兩個框（包租第十三點、轉租第十四點）。 */
export const earlyTerminationText = (t: LeaseNoticeTerms): string => `${box(t.earlyTermination === 'allowed')}得${box(t.earlyTermination === 'not_allowed')}不得`;

/** 電子通知（包租第二十點第二項、轉租第二十一點第二項）。 */
export function electronicNoticeParagraph(f: AgreedFields, { lessor, lessee }: NoticeTitles): string {
  const t = f.leaseTerms ?? {};
  const ways = t.electronicNotice === 'agreed' ? (t.electronicNoticeWays ?? []) : [];
  const emails = ways.includes('email') ? `${lessor} ${fill(f.landlordEmail)}、${lessee} ${fill(f.tenantEmail)}` : BLANK;
  // 選手機簡訊或即時通訊軟體時印雙方的聯絡電話，看得出送到哪裡（#1317）。公告沒有留格，即時通訊軟體不另開帳號的欄位
  const phones = (way: 'sms' | 'messaging'): string => (ways.includes(way) ? `：${lessor} ${fill(f.terms?.partyA?.phone)}、${lessee} ${fill(f.terms?.partyB?.phone)}` : '');
  return `前項之通知得經租賃雙方約定以${box(ways.includes('email'))}電子郵件信箱：${emails}${box(ways.includes('sms'))}手機簡訊${phones('sms')}${box(ways.includes('messaging'))}即時通訊軟體${phones('messaging')}以文字顯示方式為之。`;
}

/** 個人那一方的一行。公告沒有列統一編號（身分證明文件編號），不印。公司只換兩個名稱。 */
function personLine(title: string, name: string, contact: LeasePartyContact | undefined): string {
  const company = contact?.kind === 'company';
  return `${title}之${company ? '名稱' : '姓名'}：${fill(name)}、${company ? '營業登記地址' : '戶籍地址'}：${fill(contact?.registeredAddress)}、通訊地址：${fill(contact?.mailingAddress)}、聯絡電話：${fill(contact?.phone)}。`;
}

/** 當事人及相關人員基本資料（包租第二十三點、轉租第二十四點，#1317）。個人那一方在前，次序與項目照公告。 */
export function partiesParagraphs(type: 'master_lease' | 'sublease', f: AgreedFields, { lessor, lessee }: NoticeTitles): string {
  const lessorSide = { title: lessor, name: f.landlordName, email: f.landlordEmail, contact: f.terms?.partyA };
  const lesseeSide = { title: lessee, name: f.tenantName, email: f.tenantEmail, contact: f.terms?.partyB };
  const [person, operator] = type === 'master_lease' ? [lessorSide, lesseeSide] : [lesseeSide, lessorSide];
  const company = operator.contact;
  const manager = f.terms?.manager;
  return paragraphs(
    '本契約應記載當事人、租賃住宅管理人員及其基本資料如下：',
    items([
      personLine(person.title, person.name, person.contact),
      `${operator.title}之公司名稱：${fill(company?.entityName ?? operator.name)}、代表人姓名：${fill(company?.representative)}、統一編號：${fill(company?.taxId)}、登記證字號：${fill(company?.licenseNo)}、營業地址：${fill(company?.registeredAddress)}、聯絡電話：${fill(company?.phone)}、電子郵件信箱：${fill(operator.email)}。`,
      `租賃住宅管理人員之姓名：${fill(manager?.name)}、證書字號：${fill(manager?.certificateNo)}、通訊地址：${fill(manager?.mailingAddress)}、聯絡電話：${fill(manager?.phone)}、電子郵件信箱：${fill(manager?.email)}。`,
    ]),
  );
}

/** 公證與逕受強制執行（包租第二十一點、轉租第二十二點）。`guarantorLead` 是保證人那一句的開頭，兩份公告不同。 */
export function notarizationParagraphs(t: LeaseNoticeTerms, titles: NoticeTitles, guarantorLead: '前項後段' | '前項'): string {
  const enforcement = t.notarization === 'agreed' ? t.enforcement : undefined;
  const enforced = enforcement === 'agreed' ? (t.enforcementItems ?? []) : [];
  const [vacate, arrears, deposit] = enforcementItems(titles);
  return paragraphs(
    `本契約租賃雙方${box(t.notarization === 'agreed')}同意${box(t.notarization === 'not_agreed')}不同意辦理公證。`,
    `本契約經辦理公證者，租賃雙方${box(enforcement === 'not_agreed')}不同意；${box(enforcement === 'agreed')}同意公證書載明下列事項應逕受強制執行：`,
    `${box(enforced.includes('vacate'))}（一）${vacate}`,
    `${box(enforced.includes('arrears'))}（二）${arrears}`,
    `${box(enforced.includes('deposit'))}（三）${deposit}`,
    `公證書載明金錢債務逕受強制執行時，如有保證人者，${guarantorLead}第${BLANK}款之效力及於保證人。`,
  );
}
