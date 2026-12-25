// 住宅租賃契約書範本 v7 的條文（#1335、ADR-0030 決議 1）。
//
// 依內政部「住宅租賃定型化契約應記載及不得記載事項」（114 年 4 月 18 日台內地字第 1140113583 號公告修正）逐點撰寫。
// 原文見 docs/research/asset-mgmt-platform/legal-sources/lease-notice-text.md。
// 條次與公告的點次一一對應：第 N 條就是應記載事項第 N 點，公告內「第 X 點」的引用改寫成「第 X 條」。
// 公告的勾選框照公告印：選了的印實心方塊，沒有選過的印空白方塊，不印成雙方已經約定（沒有預設值，terms.ts）。
// 沒有值的填寫處印底線。所以空白草稿的條文能逐字對回公告原文，差異都登記在 deviations.ts（clauses.test.ts 逐字比對）。
// 第二、四、六、七、二十三點的欄位由其他票處理（deviations.ts 的 LEASE_NOTICE_PENDING），在那之前照公告印空白。
// 第二條引用附件一「租賃標的現況確認書」、第十一條引用附件三「承租人負責修繕項目及範圍確認書」，兩份附件在 PDF 簽署欄之後（#1338）。
// 和住宅轉租契約公告文字相同的段落，用 shared.ts 的同一份寫法，只換稱謂。
// 不得記載事項十點不另成條文，由測試守住：條文不得含這十種記載。
// 線上簽署與紙本簽署印出的條文相同，只有第二十二條第一項的作成方式不同。
// 只有純函式與字串（不碰 fs / pdf-lib），client 端也能引用。

import { RETIRED_FROM_V7, clauseSnapshots } from '../clause-library';
import { rightsScopeText, type ContractClause } from '../contract-clauses';
import { contractEquipmentAnnex } from '../equipment';
import { depositMonthsText } from '../lease-family-terms';
import { items, numberClauses, paragraphs, type NoticeClause, type NoticePoint } from '../lease-family-clauses';
import { partyLabels } from '../labels';
import { BLANK, box, fill, fillAmount, rocDate } from '../official-forms';
import type { SigningMethod } from '../signing-module/provider';
import type { LeaseContractFields, LeaseNoticeTerms } from '../types';
import { ELECTRONIC_EFFECT_PARAGRAPH } from './deviations';
import {
  DEEMED_HANDOVER_PARAGRAPH,
  enforcementItems,
  heirTerminationParagraph,
  leftoverCostParagraph,
  lesseeDutyParagraphs,
  lesseeTerminationReasons,
  lessorTerminationArrearsAndUse,
  lessorTerminationDamageAndRenovation,
  partialLossParagraph,
  renovationParagraphs,
  repairParagraphs,
  residentialUseParagraph,
  type NoticeTitles,
} from './shared';

const LABELS = partyLabels('lease');
const LESSOR = LABELS.partyA; // 出租人
const LESSEE = LABELS.partyB; // 承租人
const TITLES: NoticeTitles = { lessor: LESSOR, lessee: LESSEE };

/** 公告「應記載事項」的二十三點，點次與標題照公告原文。 */
export const LEASE_RECORDED_POINTS: readonly NoticePoint[] = [
  { point: 1, title: '契約審閱期' },
  { point: 2, title: '租賃標的' },
  { point: 3, title: '租賃期間' },
  { point: 4, title: '租金約定及支付' },
  { point: 5, title: '押金約定及返還' },
  { point: 6, title: '租賃期間相關費用之約定' },
  { point: 7, title: '稅費負擔之約定' },
  { point: 8, title: '使用租賃住宅之限制' },
  { point: 9, title: '修繕' },
  { point: 10, title: '室內裝修' },
  { point: 11, title: '出租人之義務及責任' },
  { point: 12, title: '承租人之義務及責任' },
  { point: 13, title: '租賃住宅部分滅失' },
  { point: 14, title: '任意終止租約之約定' },
  { point: 15, title: '租賃住宅之返還' },
  { point: 16, title: '租賃住宅所有權之讓與' },
  { point: 17, title: '出租人提前終止租約' },
  { point: 18, title: '承租人提前終止租約' },
  { point: 19, title: '遺留物之處理' },
  { point: 20, title: '履行本契約之通知' },
  { point: 21, title: '其他約定' },
  { point: 22, title: '契約及其相關附件效力' },
  { point: 23, title: '當事人及其基本資料' },
];

/** 公告「不得記載事項」的十點，照公告原文。 */
export const LEASE_PROHIBITED_POINTS: readonly NoticePoint[] = [
  { point: 1, title: '不得記載拋棄審閱期間。' },
  { point: 2, title: '不得記載廣告僅供參考。' },
  { point: 3, title: '不得記載承租人不得申報租賃費用支出。' },
  { point: 4, title: '不得記載承租人不得遷入戶籍。' },
  { point: 5, title: '不得記載應由出租人負擔之稅賦，若較出租前增加時，其增加部分由承租人負擔。' },
  { point: 6, title: '不得記載免除或限制民法上出租人故意不告知之瑕疵擔保責任。' },
  { point: 7, title: '不得記載承租人須繳回契約書。' },
  { point: 8, title: '不得記載本契約之通知，僅以電話方式為之。' },
  { point: 9, title: '不得記載違反強制或禁止規定。' },
  { point: 10, title: '不得記載承租人不得申請租金補貼。' },
];

export interface LeaseNoticeOptions {
  /** 交付契約全文的日期（合約的 review_delivered_on）。第一條印在「民國＿年＿月＿日」。 */
  reviewDeliveredOn?: string | null;
  /** 第二十二條第一項的作成方式。沒有帶時是線上。 */
  signingMethod?: SigningMethod;
}

function propertyMark(f: LeaseContractFields): string {
  const scope = f.rightsScope ? rightsScopeText(f.rightsScope) : BLANK;
  const hasEquipment = contractEquipmentAnnex(f).length > 0;
  return paragraphs(
    '（一）租賃住宅標示：',
    `1、門牌：${fill(f.propertyAddress)}（基地坐落${BLANK}段${BLANK}小段${BLANK}地號。）。無門牌者，其房屋稅籍編號：${BLANK}或其位置略圖。`,
    `2、專有部分建號${BLANK}，權利範圍${scope}，面積共計${BLANK}平方公尺。`,
    `（1）主建物面積：${BLANK}層${BLANK}平方公尺，${BLANK}層${BLANK}平方公尺，${BLANK}層${BLANK}平方公尺共計${BLANK}平方公尺，用途${BLANK}。`,
    `（2）附屬建物用途${BLANK}，面積${BLANK}平方公尺。`,
    `3、共有部分建號${BLANK}，權利範圍${BLANK}，持分面積${BLANK}平方公尺。`,
    `4、車位：□有（汽車停車位${BLANK}個、機車停車位${BLANK}個）□無。`,
    `5、□有□無設定他項權利，若有，權利種類：${BLANK}。`,
    '6、□有□無查封登記。',
    '（二）租賃範圍：',
    `1、租賃住宅□全部□部分：第${BLANK}層□房間${BLANK}間□第${BLANK}室，面積${BLANK}平方公尺（如「租賃住宅位置格局示意圖」標註之租賃範圍）。`,
    '2、車位（如無則免填）：',
    `（1）汽車停車位種類及編號：地上（下）第${BLANK}層□平面式停車位□機械式停車位，編號第${BLANK}號車位${BLANK}個。（如無則免填）`,
    `（2）機車停車位：地上（下）第${BLANK}層編號第${BLANK}號或其位置示意圖。`,
    `（3）使用時間：□全日□日間□夜間□其他${BLANK}。`,
    `3、租賃附屬設備：${box(hasEquipment)}有${box(!hasEquipment)}無附屬設備，若有，詳如附件一租賃標的現況確認書。`,
    `4、其他：${BLANK}。`,
  );
}

/** 費用的一項：由出租人負擔、由承租人負擔、其他。第六點由 #1336 處理，在那之前三個框都不勾。 */
const feeChoices = (name: string): string[] => [`${name}：`, `□由${LESSOR}負擔。`, `□由${LESSEE}負擔。`, `□其他：${BLANK}。`];

function feeClause(): string {
  return paragraphs(
    '租賃期間，使用租賃住宅所生之相關費用，依下列約定辦理：',
    '（一）管理費：',
    `□由${LESSOR}負擔。`,
    `□由${LESSEE}負擔。`,
    `租賃住宅每月${BLANK}元整。`,
    `停車位每月${BLANK}元整。`,
    `租賃期間因不可歸責於租賃雙方之事由，致本費用增加者，${LESSEE}就增加部分之金額，以負擔百分之十為限；如本費用減少者，${LESSEE}負擔減少後之金額。`,
    `□其他：${BLANK}。`,
    ...feeChoices('（二）水費'),
    '（三）電費：',
    `□由${LESSOR}負擔。`,
    `□由${LESSEE}負擔。`,
    `□以用電度數計費者，每度電費不得超過該租賃標的電費單「當期每度平均電價」；如公共設施電費未向台灣電力股份有限公司申辦分攤併入租賃標的電費內者，${LESSOR}不得額外收取。`,
    `□非以用電度數計費者，${LESSOR}所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。`,
    ...feeChoices('（四）瓦斯費'),
    ...feeChoices('（五）網路費'),
    `（六）其他費用及其支付方式：${BLANK}。`,
  );
}

function noticeEmailText(f: LeaseContractFields): string {
  return `${LESSOR} ${fill(f.landlordEmail)}、${LESSEE} ${fill(f.tenantEmail)}`;
}

function specs(f: LeaseContractFields, options: LeaseNoticeOptions): { title: string; body: string }[] {
  const t: LeaseNoticeTerms = f.leaseTerms ?? {};
  const method = options.signingMethod ?? 'online';
  const restore = t.restoreOnReturn;
  const ways = t.electronicNotice === 'agreed' ? (t.electronicNoticeWays ?? []) : [];
  const notarized = t.notarization;
  // 第二項只在同意辦理公證時才有意義。不辦理公證時，留著的舊選擇不印
  const enforcement = notarized === 'agreed' ? t.enforcement : undefined;
  const enforced = enforcement === 'agreed' ? (t.enforcementItems ?? []) : [];
  const [vacate, arrears, deposit] = enforcementItems(TITLES);
  const extra = f.extra && f.extra.trim() ? f.extra.trim() : '無。';
  // 已停用的選用條款（RETIRED_FROM_V7）和公告衝突，v7 不印，不論合約的快照裡有沒有
  const optional = clauseSnapshots(f)
    .filter((c) => !RETIRED_FROM_V7.includes(c.id))
    .map((c) => `${c.title}：${c.body}`);
  const bodies: string[] = [
    // 1
    `住宅租賃契約（以下簡稱本契約）於民國${rocDate(options.reviewDeliveredOn)}經${LESSEE}攜回審閱（契約審閱期間至少三日）。`,
    // 2
    propertyMark(f),
    // 3
    `租賃期間自民國${rocDate(f.startDate)}起至民國${rocDate(f.endDate)}止。（租賃期間至少三十日以上）`,
    // 4
    paragraphs(
      `${LESSEE}每月租金為新臺幣（下同）${fillAmount(f.rent)}元整，每期應繳納${BLANK}個月租金，並於${box(f.payDay != null)}每月${fill(f.payDay)}日□每期${BLANK}前支付，不得藉任何理由拖延或拒絕；${LESSOR}於租賃期間亦不得藉任何理由要求調漲租金。`,
      `租金支付方式：□現金繳付□轉帳繳付：金融機構：${BLANK}，戶名：${BLANK}，帳號：${BLANK}。□其他：${BLANK}。`,
    ),
    // 5
    paragraphs(
      `押金由租賃雙方約定為${depositMonthsText(f.rent, f.deposit)}個月租金，金額為${fillAmount(f.deposit)}元整（最高不得超過二個月租金之總額）。${LESSEE}應於簽訂本契約之同時給付${LESSOR}。`,
      `前項押金除有第十二條第四項、第十四條第三項、第十五條第四項及第十九條第二項得抵充之情形外，${LESSOR}應於租期屆滿或租賃契約終止，${LESSEE}返還租賃住宅時，返還押金或抵充本契約所生債務後之賸餘押金。`,
    ),
    // 6
    feeClause(),
    // 7
    paragraphs(
      '本契約有關稅費，依下列約定辦理：',
      `（一）租賃住宅之房屋稅、地價稅由${LESSOR}負擔。`,
      `（二）本契約租賃雙方同意辦理公證者，其公證費${BLANK}元整。`,
      `□由${LESSOR}負擔。`,
      `□由${LESSEE}負擔。`,
      '□由租賃雙方平均負擔。',
      `□其他：${BLANK}。`,
      `（三）其他稅費及其支付方式：${BLANK}。`,
    ),
    // 8
    paragraphs(
      residentialUseParagraph(TITLES),
      `${LESSEE}同意遵守公寓大廈規約或其他住戶應遵行事項，不得違法使用、存放有爆炸性或易燃性物品。`,
      `${LESSEE}應經${LESSOR}同意始得將本租賃住宅之全部或一部分轉租、出借或以其他方式供他人使用，或將租賃權轉讓於他人。`,
      `前項${LESSOR}同意轉租者，應出具同意書（如附件二）載明同意轉租之範圍、期間及得終止本契約之事由，供${LESSEE}轉租時向次承租人提示。`,
    ),
    // 9
    paragraphs(
      `租賃住宅或附屬設備損壞時，應由${LESSOR}負責修繕。但租賃雙方另有約定、習慣或其損壞係可歸責於${LESSEE}之事由者，不在此限。`,
      ...repairParagraphs(TITLES),
    ),
    // 10
    paragraphs(
      ...renovationParagraphs(TITLES),
      `第一項情形，${LESSEE}返還租賃住宅時，應${box(restore === 'restore')}負責回復原狀${box(restore === 'as_is')}現況返還${box(restore === 'other')}其他${
        restore === 'other' && t.restoreOtherNote?.trim() ? `：${t.restoreOtherNote.trim()}` : BLANK
      }。`,
    ),
    // 11
    paragraphs(
      `${LESSOR}應出示有權出租本租賃住宅之證明文件及國民身分證或其他足資證明身分之文件，供${LESSEE}核對。`,
      `${LESSOR}應以合於所約定居住使用之租賃住宅，交付${LESSEE}，並應於租賃期間保持其合於居住使用之狀態。`,
      `${LESSOR}與${LESSEE}簽訂本契約前，租賃住宅有由${LESSEE}負責修繕之項目及範圍者，${LESSOR}應先向${LESSEE}說明並經${LESSEE}確認（如附件三），未經約明確認者，${LESSOR}應負責修繕，並提供有修繕必要時之聯絡方式。`,
      `依第六條規定約定電費由${LESSEE}負擔者，${LESSOR}應提供${LESSEE}租賃標的之電費資訊。${LESSEE}亦得逕向台灣電力股份有限公司申辦查詢租賃期間之有關電費資訊。`,
    ),
    // 12
    paragraphs(
      ...lesseeDutyParagraphs(TITLES),
      `${LESSEE}違反前項義務，致租賃住宅毀損或滅失者，應負損害賠償責任。但依約定之方法或依租賃住宅之性質使用、收益，致有變更或毀損者，不在此限。`,
      `前項${LESSEE}應賠償之金額，得由第五條第一項規定之押金中抵充，如有不足，並得向${LESSEE}請求給付不足之金額。`,
      `${LESSEE}經${LESSOR}同意轉租者，與次承租人簽訂轉租契約時，應不得逾${LESSOR}同意轉租之範圍及期間，並應於簽訂轉租契約後三十日內，以書面將轉租範圍、期間、次承租人之姓名及通訊住址等相關資料通知${LESSOR}。`,
    ),
    // 13
    partialLossParagraph(TITLES),
    // 14
    paragraphs(
      `本契約於期限屆滿前，除依第十七條及第十八條規定得提前終止租約外，租賃雙方${box(t.earlyTermination === 'allowed')}得${box(t.earlyTermination === 'not_allowed')}不得任意終止租約。`,
      '依前項約定得終止租約者，租賃之一方應至少於終止前一個月通知他方。一方未為先期通知而逕行終止租約者，應賠償他方最高不得超過一個月租金額之違約金。',
      `前項${LESSEE}應賠償之違約金，得由第五條第一項規定之押金中抵充，如有不足，並得向${LESSEE}請求給付不足之金額。`,
      `租期屆滿前，依第一項終止租約者，${LESSOR}已預收之租金應返還予${LESSEE}。`,
    ),
    // 15
    paragraphs(
      `租賃關係消滅時，${LESSOR}應即結算租金及第六條約定之相關費用，並會同${LESSEE}共同完成屋況及附屬設備之點交手續，${LESSEE}應將租賃住宅返還${LESSOR}並遷出戶籍或其他登記。`,
      DEEMED_HANDOVER_PARAGRAPH,
      `${LESSEE}未依第一項規定返還租賃住宅時，${LESSOR}應即明示不以不定期限繼續契約，並得向${LESSEE}請求未返還租賃住宅期間之相當月租金額，及相當月租金額計算之違約金（未足一個月者，以日租金折算）至返還為止。`,
      `前項金額與${LESSEE}未繳清之租金及第六條約定之相關費用，${LESSOR}得由第五條第一項規定之押金中抵充，如有不足，並得向${LESSEE}請求給付不足之金額或費用。`,
    ),
    // 16
    paragraphs(
      `${LESSOR}於租賃住宅交付後，${LESSEE}占有中，縱將其所有權讓與第三人，本契約對於受讓人仍繼續存在。`,
      `前項情形，${LESSOR}應移交押金及已預收之租金與受讓人，並以書面通知${LESSEE}。`,
      '本契約如未經公證，其期限逾五年者，不適用前二項之規定。',
    ),
    // 17
    paragraphs(
      `租賃期間有下列情形之一者，${LESSOR}得提前終止租約，且${LESSEE}不得要求任何賠償：`,
      items([
        `${LESSOR}為重新建築而必要收回。`,
        `${LESSEE}遲付租金之總額達二個月之租金額，經${LESSOR}定相當期限催告，仍不為支付。`,
        ...lessorTerminationArrearsAndUse(TITLES),
        `${LESSEE}違反第八條第三項規定，擅自將租賃住宅轉租或轉讓租賃權予他人。`,
        ...lessorTerminationDamageAndRenovation(TITLES),
      ]),
      `${LESSOR}依前項規定提前終止租約者，應依下列規定期限，檢附相關事證，以書面通知${LESSEE}。但依前項第五款及第十款規定終止者，得不先期通知：`,
      items(['依前項第一款規定終止者，於終止前三個月。', '依前項第二款至第四款、第六款至第九款規定終止者，於終止前三十日。']),
    ),
    // 18
    paragraphs(
      `租賃期間有下列情形之一者，${LESSEE}得提前終止租約，${LESSOR}不得要求任何賠償：`,
      items([
        `租賃住宅未合於所約定居住使用，並有修繕之必要，經${LESSEE}定相當期限催告，仍不於期限內修繕。`,
        `租賃住宅因不可歸責${LESSEE}之事由致一部滅失，且其存餘部分不能達租賃之目的。`,
        ...lesseeTerminationReasons(TITLES),
      ]),
      `${LESSEE}依前項各款規定提前終止租約者，應於終止前三十日，檢附相關事證，以書面通知${LESSOR}。但前項第三款前段其情況危急者，得不先期通知。`,
      heirTerminationParagraph(TITLES),
    ),
    // 19
    paragraphs(
      `租賃關係消滅，依第十五條完成點交或視為完成點交之手續後，${LESSEE}仍於租賃住宅有遺留物者，除租賃雙方另有約定外，經${LESSOR}定相當期限向${LESSEE}催告，屆期仍不取回時，視為拋棄其所有權。`,
      leftoverCostParagraph(TITLES),
    ),
    // 20
    paragraphs(
      '除本契約另有約定外，租賃雙方相互間之通知，以郵寄為之者，應以本契約所記載之地址為準。',
      '如因地址變更未告知他方，致通知無法到達時，以第一次郵遞之日期推定為到達日。',
      `第一項之通知得經租賃雙方約定以${box(ways.includes('email'))}電子郵件信箱：${ways.includes('email') ? noticeEmailText(f) : BLANK}${box(
        ways.includes('sms'),
      )}手機簡訊${box(ways.includes('messaging'))}即時通訊軟體以文字顯示方式為之。`,
    ),
    // 21
    paragraphs(
      `本契約租賃雙方${box(notarized === 'agreed')}同意${box(notarized === 'not_agreed')}不同意辦理公證。`,
      `本契約經辦理公證者，租賃雙方${box(enforcement === 'not_agreed')}不同意；${box(enforcement === 'agreed')}同意公證書載明下列事項應逕受強制執行：`,
      `${box(enforced.includes('vacate'))}一、${vacate}`,
      `${box(enforced.includes('arrears'))}二、${arrears}`,
      `${box(enforced.includes('deposit'))}三、${deposit}`,
      `公證書載明金錢債務逕受強制執行時，如有保證人者，前項後段第${BLANK}款之效力及於保證人。`,
      `其他約定事項：${extra}`,
      ...optional,
    ),
    // 22
    paragraphs(method === 'paper' ? '本契約自簽約日起生效，租賃雙方各執一份契約正本。' : ELECTRONIC_EFFECT_PARAGRAPH, '本契約廣告及相關附件視為本契約之一部分。'),
    // 23
    paragraphs(
      '本契約應記載當事人及其基本資料：',
      items([
        `${LESSEE}之姓名（名稱）、統一編號（身分證明文件編號）、戶籍地址（營業登記地址）、通訊地址、聯絡電話。`,
        `${LESSOR}之姓名（名稱）、統一編號（身分證明文件編號）、戶籍地址（營業登記地址）、通訊地址、聯絡電話。`,
      ]),
    ),
  ];
  return LEASE_RECORDED_POINTS.map((p, i) => ({ title: p.title, body: bodies[i] }));
}

/** 條文：標題已含條次，並帶公告的點次。條數固定二十三條，其他約定事項與選用條款收在第二十一條。 */
export function buildLeaseNoticeClauses(fields: LeaseContractFields, options: LeaseNoticeOptions = {}): NoticeClause[] {
  return numberClauses(specs(fields, options), '應記載事項');
}

/** PDF 與確認頁用的形狀。 */
export function buildLeaseNoticeContractClauses(fields: LeaseContractFields, options: LeaseNoticeOptions = {}): ContractClause[] {
  return buildLeaseNoticeClauses(fields, options).map(({ title, body }) => ({ title, body }));
}
