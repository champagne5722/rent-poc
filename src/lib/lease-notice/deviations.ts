// 住宅租賃契約範本 v7（#1335）和公告原文不同的地方，與這張票還沒處理的點。
//
// 1. LEASE_NOTICE_DEVIATIONS：平台條文和公告原文的差異。測試把公告原文套用這些差異之後，和空白草稿的條文逐字比對（去掉空白、底線與勾選與否），
//    所以沒有登記在這裡的差異會讓測試失敗（clauses.test.ts）。
// 2. LEASE_SUBLEASE_DIFFERENCES：住宅租賃與住宅轉租兩份公告文字不同、所以不共用寫法的段落。文字相同的段落在 shared.ts。
// 3. LEASE_NOTICE_PENDING：公告要求、但由其他票處理的點。這些點照公告印空白的勾選框與填寫處，不印成雙方已經約定的內容。
// 4. LEASE_NOTICE_NOT_PROVIDED：公告有、但平台決定不提供的文件，不掛在任何票上（第八點第四項的附件二）。
// 只有資料，client 端也能引用。

import type { OfficialDeviation } from '../official-forms';
import { ELECTRONIC_CONTRACT_DAY } from '../master-lease-annex/contract-date';
import type { SigningMethod } from '../signing-module/provider';

/** 一處差異。`methods` 沒有寫時，線上與紙本都適用。 */
export interface LeaseNoticeDeviation extends OfficialDeviation {
  methods?: readonly SigningMethod[];
}

/** 全文的點次引用改成條次的那一筆差異的位置名稱。測試把公告原文的「第Ｘ點」換成「第Ｘ條」。 */
export const POINT_TO_ARTICLE_WHERE = '全文';

/** 線上簽署時第二十二條第一項的寫法。和包租契約書、轉租契約書的線上寫法相同。 */
export const ELECTRONIC_EFFECT_PARAGRAPH = `本契約以電子文件方式作成，自${ELECTRONIC_CONTRACT_DAY}（簽約日）起生效，租賃雙方各自留存一份電子檔，效力與契約正本相同。`;

export const LEASE_NOTICE_DEVIATIONS: readonly LeaseNoticeDeviation[] = [
  {
    where: POINT_TO_ARTICLE_WHERE,
    official: '第Ｘ點',
    ours: '第Ｘ條',
    reason: '契約的條次就是公告的點次（第 N 條是應記載事項第 N 點），條文內引用的點次改寫成條次，和轉租契約書的寫法相同。',
  },
  {
    where: '第一點',
    official: '攜回審閱__日（',
    ours: '攜回審閱（',
    reason:
      '審閱的日數要到簽署時才確定，送出 PDF 時還不知道。平台記錄交付契約全文的日期印在「民國＿年＿月＿日」，線上送簽前由系統擋下未滿三日的草稿（review-period.ts）；括號的「契約審閱期間至少三日」照印。',
  },
  {
    where: '第一點',
    official: '出租人簽章：承租人簽章：',
    ours: '',
    reason: '雙方在文末的簽署欄簽章，簽章涵蓋全文，含這一條。',
  },
  {
    where: '第二點',
    official: '門牌__縣(市)__鄉（鎮、市、區）__街(路)__段__巷__弄__號__樓之',
    ours: '門牌：',
    reason: '物件的地址是一整行文字，不拆成縣市、街路與門牌號。完整的標示由 #1337 處理。',
  },
  {
    where: '第二十一點',
    official: '前項後段第__款之效力及於保證人。',
    ours: '前項後段第__款之效力及於保證人。其他約定事項：無。',
    reason: '草稿的「其他約定事項」與勾選的選用條款印在「其他約定」這一條的最後，不另成一條，條次才和公告的點次相同。沒有其他約定時印「無。」。',
  },
  {
    where: '第二十二點',
    official: '本契約自簽約日起生效，租賃雙方各執一份契約正本。',
    ours: ELECTRONIC_EFFECT_PARAGRAPH,
    reason: '線上簽署沒有紙本的契約正本：以租賃雙方完成電子簽署之日為簽約日，雙方各自留存電子檔（電子簽章法第 4 條、第 9 條）。紙本簽署照公告原文。',
    methods: ['online'],
  },
];

/** 兩份公告文字不同的一處。`lease` 與 `sublease` 是各自公告的原文片段。 */
export interface NoticeDifference {
  /** 住宅租賃公告的點次與項次，例如「第九點第一項」。 */
  lease: string;
  /** 住宅轉租公告對應的點次與項次。 */
  sublease: string;
  leaseText: string;
  subleaseText: string;
  note: string;
}

/**
 * 住宅租賃與住宅轉租公告文字不同的段落（這張票處理的點）。兩份契約各照自己的公告寫，不共用。
 * 第二、四、六、七、二十三點由其他票處理，不列在這裡。
 */
export const LEASE_SUBLEASE_DIFFERENCES: readonly NoticeDifference[] = [
  { lease: '第一點', sublease: '第一點', leaseText: '住宅租賃契約', subleaseText: '住宅轉租契約', note: '契約名稱不同。' },
  { lease: '第三點', sublease: '第三點', leaseText: '（租賃期間至少三十日以上）', subleaseText: '租賃期間不得少於三十日，並不得逾包租契約之租賃期間。', note: '轉租另有不得逾包租契約期間的限制。' },
  {
    lease: '第五點第二項',
    sublease: '第五點第二項',
    leaseText: '前項押金除有第十二點第四項、第十四點第三項、第十五點第四項及第十九點第二項得抵充之情形外',
    subleaseText: '前項押金，除有第十四點第三項、第十五點第四項及第二十點第二項得抵充之情形外',
    note: '租賃多了第十二點第四項（毀損的賠償得由押金抵充），遺留物在租賃是第十九點、在轉租是第二十點。',
  },
  {
    lease: '第八點第二項',
    sublease: '第八點第二項',
    leaseText: '不得違法使用、存放有爆炸性或易燃性物品。',
    subleaseText: '不得違法使用、存放有爆炸性或易燃性物品，影響公共安全、公共衛生或居住安寧。',
    note: '轉租多了「影響公共安全、公共衛生或居住安寧」。',
  },
  {
    lease: '第八點第三項與第四項',
    sublease: '第八點第三項',
    leaseText: '承租人應經出租人同意始得將本租賃住宅之全部或一部分轉租、出借或以其他方式供他人使用，或將租賃權轉讓於他人。',
    subleaseText: '承租人不得將本租賃住宅之全部或一部分轉租，或將租賃權轉讓於他人。',
    note: '租賃經出租人同意得轉租，同意時出具附件二；轉租的承租人一律不得再轉租。',
  },
  {
    lease: '第九點第一項',
    sublease: '第九點第一項',
    leaseText: '但租賃雙方另有約定、習慣或其損壞係可歸責於承租人之事由者，不在此限。',
    subleaseText: '但其損壞係可歸責於承租人之事由者，不在此限。',
    note: '租賃得另有約定或依習慣由承租人修繕。',
  },
  {
    lease: '第十點第三項',
    sublease: '第十點第三項',
    leaseText: '承租人返還租賃住宅時，應□負責回復原狀',
    subleaseText: '承租人返還租賃住宅時，□應負責回復原狀',
    note: '勾選框的位置不同。轉租契約書（範本 v3）印選擇的文字，租賃契約書 v7 照公告印勾選框，沒有選的不印成約定。',
  },
  {
    lease: '第十一點',
    sublease: '第十一點',
    leaseText: '出租人應出示有權出租本租賃住宅之證明文件',
    subleaseText: '應出示租賃住宅服務業登記證影本',
    note: '出租的一方的義務整點不同：租賃是出租人的證明文件、修繕與電費資訊；轉租是包租業的登記證、同意轉租文件、現況確認書等十款。',
  },
  {
    lease: '第十二點第三項',
    sublease: '第十二點第三項',
    leaseText: '依租賃住宅之性質使用、收益，致有變更或毀損者',
    subleaseText: '依租賃住宅之性質使用，致有變更或毀損者',
    note: '租賃多了「收益」。',
  },
  {
    lease: '第十二點第四項與第五項',
    sublease: '第十二點',
    leaseText: '前項承租人應賠償之金額，得由第五點第一項規定之押金中抵充',
    subleaseText: '或毀損者，不在此限。十三、租賃住宅部分滅失',
    note: '租賃多兩項：賠償金額得由押金抵充、經同意轉租時的通知義務。轉租沒有這兩項。',
  },
  {
    lease: '第十四點',
    sublease: '第十四點',
    leaseText: '除依第十七點及第十八點規定得提前終止租約外，租賃雙方□得□不得任意終止租約。',
    subleaseText: '除第十七點及第十八點規定外，租賃雙方□得□不得終止租約。',
    note: '標題與四項的文字都不同：租賃是「任意終止租約之約定」，第二項引用「前項約定」，第三項多「如有不足，並得向承租人請求給付不足之金額」，第四項引用第一項；轉租第四項引用第二項。',
  },
  {
    lease: '第十五點第一項',
    sublease: '第十五點第一項',
    leaseText: '租賃關係消滅時，出租人應即結算租金及第六點約定之相關費用',
    subleaseText: '租期屆滿或租賃契約終止時，包租業應即結算承租人第六點約定之相關費用',
    note: '租賃寫「租賃關係消滅時」並結算租金。',
  },
  {
    lease: '第十五點第三項與第四項',
    sublease: '第十五點第三項與第四項',
    leaseText: '出租人應即明示不以不定期限繼續契約',
    subleaseText: '包租業應明示不以不定期限繼續契約',
    note: '租賃多「即」字；第四項租賃另含未繳清的租金，並得請求不足之金額或費用。',
  },
  {
    lease: '第十六點',
    sublease: '第十六點',
    leaseText: '本契約如未經公證，其期限逾五年者，不適用前二項之規定。',
    subleaseText: '包租契約對於受讓人仍繼續存在，本契約不因此而受影響。',
    note: '租賃是買賣不破租賃（民法第 425 條），未公證且逾五年不適用；轉租是包租契約對受讓人繼續存在。',
  },
  {
    lease: '第十七點第一項',
    sublease: '第十七點第一項',
    leaseText: '出租人得提前終止租約，且承租人不得要求任何賠償：(一)出租人為重新建築而必要收回。(二)承租人遲付租金之總額達二個月之租金額',
    subleaseText: '包租業得提前終止租約，承租人不得要求任何賠償：(一)原出租人為重新建築而必要收回。(二)承租人遲付租金之總額達二個月之金額',
    note: '租賃多「且」字；第一款是出租人自己重建；第二款寫「租金額」。',
  },
  {
    lease: '第十七點第一項第六款',
    sublease: '第十七點第一項第六款',
    leaseText: '擅自將租賃住宅轉租或轉讓租賃權予他人。',
    subleaseText: '擅自將租賃住宅轉租或轉讓租賃權予他人，經包租業阻止仍未終止轉租或轉讓契約。',
    note: '轉租多了阻止之後仍未終止的要件。',
  },
  {
    lease: '第十七點第二項',
    sublease: '第十七點第二項',
    leaseText: '但依前項第五款及第十款規定終止者，得不先期通知：',
    subleaseText: '但前項第五款及第十款有公共安全之危害情形者，得不先期通知。',
    note: '先期通知的例外與期限的款次寫法不同：租賃的三十日是第二款至第四款、第六款至第九款。',
  },
  {
    lease: '第十八點第一項',
    sublease: '第十八點第一項',
    leaseText: '(一)租賃住宅未合於所約定居住使用，並有修繕之必要，經承租人定相當期限催告，仍不於期限內修繕。(二)租賃住宅因不可歸責承租人之事由致一部滅失',
    subleaseText: '(一)租賃住宅未合於居住使用，並有修繕之必要，經承租人依第九點第二項規定催告，仍不於期限內修繕。(二)租賃住宅因不可歸責於承租人之事由致一部滅失',
    note: '首句租賃寫「有下列情形之一者」；第一款與第二款的文字不同；轉租多第六款（包租業經撤銷或廢止許可）。',
  },
  {
    lease: '第十八點第二項',
    sublease: '第十八點第二項',
    leaseText: '但前項第三款前段其情況危急者，得不先期通知。',
    subleaseText: '但前項第三款前段其情況危急或有第六款之情形者，得不先期通知。',
    note: '轉租多第六款的例外。',
  },
  {
    lease: '第十九點第一項',
    sublease: '第二十點第一項',
    leaseText: '租賃關係消滅，依第十五點完成點交或視為完成點交之手續後',
    subleaseText: '本契約租期屆滿或提前終止租約，依第十五點完成點交或視為完成點交之手續後',
    note: '點次不同（轉租第十九點是提前終止包租契約之處理）；租賃寫「租賃關係消滅」與「屆期」，轉租寫「逾期」。',
  },
  {
    lease: '第二十點',
    sublease: '第二十一點',
    leaseText: '應以本契約所記載之地址為準。如因地址變更未告知他方',
    subleaseText: '應以本契約所記載之地址為準；如因地址變更未告知他方',
    note: '租賃分成三項，第三項引用「第一項」；轉租兩項，引用「前項」。轉租契約書（範本 v3）的電子通知固定寫電子郵件信箱，租賃契約書 v7 照公告由雙方勾選。',
  },
  {
    lease: '第二十一點',
    sublease: '第二十二點',
    leaseText: '□一、承租人如於租期屆滿後不返還租賃住宅。',
    subleaseText: '□（一）承租人如於租期屆滿後不返還租賃住宅。',
    note: '三款的文字相同（共用 enforcementItems），款次寫法不同。轉租契約書印同意或不同意的文字，租賃契約書 v7 照公告印勾選框。',
  },
  {
    lease: '第二十二點',
    sublease: '第二十三點',
    leaseText: '本契約廣告及相關附件視為本契約之一部分。',
    subleaseText: '包租業之廣告及相關附件視為本契約之一部分。',
    note: '租賃寫「本契約廣告」；轉租寫「包租業之廣告」。',
  },
];

/** 公告要求、但由其他票處理的點。條文照公告印空白的勾選框與填寫處。 */
export const LEASE_NOTICE_PENDING: readonly { point: number; ticket: number; what: string }[] = [
  { point: 2, ticket: 1337, what: '租賃標的的完整標示（地號、建號、面積、權利範圍、車位、租賃範圍、他項權利與查封）' },
  { point: 4, ticket: 1336, what: '每期繳納幾個月租金與租金支付方式' },
  { point: 6, ticket: 1336, what: '管理費、水費、電費、瓦斯費、網路費與其他費用的負擔' },
  { point: 7, ticket: 1336, what: '公證費與其他稅費的負擔' },
  { point: 20, ticket: 1337, what: '第二十點第一項通知用的地址（契約記載的地址）' },
  { point: 23, ticket: 1337, what: '當事人的統一編號、戶籍地址、通訊地址與聯絡電話' },
];

/**
 * 公告有，但平台決定不提供的文件。不掛在任何票上，條文照公告印，不另改。
 * 第八點第四項的附件二（出租人同意轉租範圍、租賃期間及終止租約事由確認書）：使用者決定這一期不做，屋主自租維持房客不得轉租。
 * 平台不提供這份文件，不影響契約效力；屋主真的要同意轉租時，用紙本的公告格式。之後要做時重開 #1338 另議。
 */
export const LEASE_NOTICE_NOT_PROVIDED: readonly { point: number; what: string; reason: string; decidedBy: string }[] = [
  {
    point: 8,
    what: '第八點第四項出租人同意轉租時出具的同意書（附件二）',
    reason: '這一期屋主自租維持承租人不得轉租，平台不提供同意轉租的文件；屋主真的要同意轉租時，用紙本的公告格式。',
    decidedBy: 'https://github.com/champagne5722/rent-poc/issues/1511#issuecomment-8044488532',
  },
];
