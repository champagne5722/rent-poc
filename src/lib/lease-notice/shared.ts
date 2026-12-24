// 住宅租賃契約與住宅轉租契約共用的條文段落（#1335）。
//
// 兩份公告（住宅租賃定型化契約應記載及不得記載事項、住宅轉租定型化契約應記載及不得記載事項）有許多段落的文字相同，
// 只差出租的一方的稱謂：租賃是「出租人」，轉租是「包租業」。這些段落只在這裡寫一次，兩份契約都呼叫這裡，只換稱謂。
// 公告的點次引用照契約的寫法改成條次（第八點 → 第八條）。兩份契約這幾點的點次相同，所以引用的條次也相同。
// 兩份公告文字不同的段落不放這裡，差異逐項登記在 deviations.ts 的 LEASE_SUBLEASE_DIFFERENCES。
// 轉租契約改用這裡之後，印出的條文一字不變（sublease-clauses.golden.test.ts）。
// 只有純函式與字串，client 端也能引用。

/** 出租的一方與承租的一方在條文裡的稱謂。 */
export interface NoticeTitles {
  /** 租賃契約是出租人，轉租契約是包租業。 */
  lessor: string;
  /** 兩份契約都是承租人。 */
  lessee: string;
}

/** 第八點第一項：供居住使用。 */
export const residentialUseParagraph = ({ lessee }: NoticeTitles): string => `本租賃住宅係供居住使用，${lessee}不得變更用途。`;

/** 第九點第二項到第四項：催告修繕、修繕的必要行為、修繕期間扣除租金。 */
export const repairParagraphs = ({ lessor, lessee }: NoticeTitles): string[] => [
  `前項由${lessor}負責修繕者，${lessee}得定相當期限催告修繕，如${lessor}未於${lessee}所定相當期限內修繕時，${lessee}得自行修繕，並請求${lessor}償還其費用或於第四條約定之租金中扣除。`,
  `${lessor}為修繕租賃住宅所為之必要行為，應於相當期間先期通知，${lessee}無正當理由不得拒絕。`,
  `前項${lessor}於修繕期間，致租賃住宅全部或一部不能居住使用者，${lessee}得請求${lessor}扣除該期間全部或一部之租金。`,
];

/** 第十點第一項與第二項：室內裝修要經同意，裝修增設部分的修繕。 */
export const renovationParagraphs = ({ lessor, lessee }: NoticeTitles): string[] => [
  `${lessee}有室內裝修之需要，應經${lessor}同意並依相關法令規定辦理，且不得損害原有建築結構之安全。`,
  `${lessee}經${lessor}同意裝修者，其裝修增設部分若有損壞，由${lessee}負責修繕。`,
];

/** 第十二點第一項與第二項：承租人出示身分證明文件、善良管理人之注意。 */
export const lesseeDutyParagraphs = ({ lessor, lessee }: NoticeTitles): string[] => [
  `${lessee}應於簽訂本契約時，出示國民身分證或其他足資證明身分之文件，供${lessor}核對。`,
  `${lessee}應以善良管理人之注意，保管、使用租賃住宅。`,
];

/** 第十三點：租賃住宅部分滅失。 */
export const partialLossParagraph = ({ lessee }: NoticeTitles): string =>
  `租賃關係存續中，因不可歸責於${lessee}之事由，致租賃住宅之一部滅失者，${lessee}得按滅失之部分，請求減少租金。`;

/** 第十五點第二項：未會同點交視為完成點交。 */
export const DEEMED_HANDOVER_PARAGRAPH = '前項租賃之一方未會同點交，經他方定相當期限催告仍不會同者，視為完成點交。';

/** 第十七點第一項第三款到第五款：出租的一方得提前終止租約的事由。 */
export const lessorTerminationArrearsAndUse = ({ lessor, lessee }: NoticeTitles): string[] => [
  `${lessee}積欠管理費或其他應負擔之費用達二個月之租金額，經${lessor}定相當期限催告，仍不為支付。`,
  `${lessee}違反第八條第一項規定，擅自變更用途，經${lessor}阻止仍繼續為之。`,
  `${lessee}違反第八條第二項規定，違法使用、存放有爆炸性或易燃性物品，經${lessor}阻止仍繼續為之。`,
];

/** 第十七點第一項第七款到第十款：毀損與室內裝修。 */
export const lessorTerminationDamageAndRenovation = ({ lessor, lessee }: NoticeTitles): string[] => [
  `${lessee}毀損租賃住宅或附屬設備，經${lessor}定相當期限催告修繕仍不為修繕或相當之賠償。`,
  `${lessee}違反第十條第一項規定，未經${lessor}同意，擅自進行室內裝修，經${lessor}阻止仍繼續為之。`,
  `${lessee}違反第十條第一項規定，未依相關法令規定進行室內裝修，經${lessor}阻止仍繼續為之。`,
  `${lessee}違反第十條第一項規定，進行室內裝修，損害原有建築結構之安全。`,
];

/** 第十八點第一項第三款到第五款：承租人得提前終止租約的事由。 */
export const lesseeTerminationReasons = ({ lessee }: NoticeTitles): string[] => [
  `租賃住宅有危及${lessee}或其同居人之安全或健康之瑕疵；${lessee}於簽約時已明知該瑕疵或拋棄終止租約權利者，亦同。`,
  `${lessee}因疾病、意外產生有長期療養之需要。`,
  `因第三人就租賃住宅主張其權利，致${lessee}不能為約定之居住使用。`,
];

/** 第十八點第三項：承租人死亡時繼承人得終止租約。 */
export const heirTerminationParagraph = ({ lessee }: NoticeTitles): string =>
  `${lessee}死亡，其繼承人得主張終止租約，其通知期限及方式，準用前項規定。`;

/** 遺留物的處理費用（租賃第十九點第二項、轉租第二十點第二項）。 */
export const leftoverCostParagraph = ({ lessor, lessee }: NoticeTitles): string =>
  `${lessor}處理前項遺留物所生費用，得由第五條第一項規定之押金中抵充，如有不足，並得向${lessee}請求給付不足之費用。`;

/** 公證書載明應逕受強制執行的三款事項（租賃第二十一點、轉租第二十二點）。款次的寫法兩份公告不同，由呼叫端加。 */
export const enforcementItems = ({ lessor, lessee }: NoticeTitles): [string, string, string] => [
  `${lessee}如於租期屆滿後不返還租賃住宅。`,
  `${lessee}未依約給付之欠繳租金、費用及${lessor}或租賃住宅所有權人代繳之管理費，或違約時應支付之金額。`,
  `${lessor}如於租期屆滿或本契約終止時，應返還${lessee}之全部或一部押金。`,
];
