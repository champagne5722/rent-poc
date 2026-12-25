// 住宅租賃契約書的附件一「租賃標的現況確認書」（#1338）。純資料，沒有 fs，client 端也能引用。
//
// 依內政部「住宅租賃定型化契約應記載及不得記載事項」附件一撰寫（114 年 4 月 18 日台內地字第 1140113583 號公告修正）。
// 原文見 docs/research/asset-mgmt-platform/legal-sources/lease-notice-text.md。應記載事項第二點第二款第三目：「若有，詳如附件一租賃標的現況確認書」。
// 住宅租賃契約書範本 v7 起附上（lease-notice/clauses.ts 第二條引用它）。和包租契約書範本的附件一（definition.ts）共用內容形狀、畫面與檢核的寫法，
// 兩份公告不同的地方列在 LEASE_CONDITION_ANNEX_DIFFERENCES。第 5、6、7、9 項多「由承租人修繕／改善」，第 7 項多「有無超過容許值」與處理方式，
// 第 9 項的處理方式是四選一，所以用不同的鍵（waterHandling），不沿用包租的 waterRepair。
// 第 12 項附屬設備由契約的設備表自動產生，不另外填（index.ts 的 leaseConditionAnnexOf）。
// 內容的標記寫法同 definition.ts：`[鍵=值]` 是勾選框，`{鍵}` 是填寫處。

import type { OfficialDeviation } from '../official-forms';
import { CONDITION_ANNEX_ITEMS, type ConditionAnnexItem } from './definition';

/** 簽章欄的兩方，照公告的順序。 */
export const LEASE_CONDITION_ANNEX_SIGNERS: readonly string[] = ['出租人', '承租人'];

/** 第 12 項由設備表產生，不另外填。畫面用它把這一項顯示成唯讀。 */
export const LEASE_CONDITION_ANNEX_EQUIPMENT_ITEM = 12;

/** 第 3 項的「有無車位」。公告沒有這個勾選框；選「無」時這一項印「無。」，不印空白的車位欄（主控的判斷，登記在差異清單）。 */
export const LEASE_PARKING_KEY = 'parking';

/** 和包租附件一不同的項目。其餘項目的內容與備註和包租的一字不差，直接沿用。 */
const OVERRIDES: Readonly<Record<number, Partial<ConditionAnnexItem>>> = {
  4: {
    remark: '非屬應設置火警自動警報設備之住宅所有權人應依消防法第六條第五項規定設置及維護住宅用火災警報器。',
  },
  3: {
    content:
      '汽車停車位種類及編號：\n地上（下）第{carLevel}層[carType=flat]平面式停車位[carType=mechanical]機械式停車位[carType=other]其他{carTypeOther}。\n編號：第{carNo}號停車位{carCount}個，[carDeed=yes]有[carDeed=no]無獨立權狀。\n[carPlan=yes]有[carPlan=no]無檢附分管協議及圖說。\n機車停車位：地上（下）第{scooterLevel}層，編號第{scooterNo}號車位{scooterCount}個或其位置示意圖。',
    gate: { key: LEASE_PARKING_KEY, label: '有無停車位', yes: '有停車位', no: '無停車位', noneText: '無。' },
  },
  5: {
    content:
      '[leak=yes]有[leak=no]無滲漏水之情形，若有，滲漏水處：{leakPlace}。\n滲漏水處之處理：\n[leakHandling=repair]由出租人修繕後交屋。\n[leakHandling=tenant]由承租人修繕。\n[leakHandling=as_is]以現況交屋。\n[leakHandling=other]其他{leakHandlingOther}。',
  },
  6: {
    content:
      '[radiationTest=yes]有[radiationTest=no]無曾經做過輻射屋檢測？\n若有，請檢附檢測證明文件。\n檢測結果[radiationAbnormal=yes]有[radiationAbnormal=no]無輻射異常，若有異常之處理：\n[radiationHandling=repair]由出租人改善後交屋。\n[radiationHandling=tenant]由承租人改善。\n[radiationHandling=as_is]以現況交屋。\n[radiationHandling=other]其他{radiationHandlingOther}。',
    remark:
      '七十一年至七十三年領得使用執照之建築物，應特別留意檢測。核能安全委員會網站已提供「現年劑量達1毫西弗以上輻射屋查詢系統」供民眾查詢輻射屋資訊，如欲進行改善，應向核能安全委員會洽詢技術協助。',
  },
  7: {
    content:
      '[chlorideTest=yes]有[chlorideTest=no]無曾經做過鋼筋混凝土中水溶性氯離子含量檢測（例如海砂屋檢測事項）；若有，檢測結果：{chlorideResult}。\n[chlorideExceeded=yes]有[chlorideExceeded=no]無超過容許值含量，若有超過之處理：\n[chlorideHandling=repair]由出租人修繕後交屋。\n[chlorideHandling=tenant]由承租人修繕。\n[chlorideHandling=as_is]以現況交屋。\n[chlorideHandling=other]其他{chlorideHandlingOther}。',
    remark:
      '一、八十三年七月二十一日以前，CNS 3090 無訂定鋼筋混凝土中最大水溶性氯離子含量（依水溶法）容許值。\n二、八十三年七月二十二日至八十七年六月二十四日依建築法規申報施工勘驗之建築物，參照八十三年七月二十二日修訂公布之 CNS 3090 檢測標準，鋼筋混凝土中最大水溶性氯離子含量（依水溶法）容許值為 0.6 ㎏/m3。\n三、八十七年六月二十五日至一百零四年一月十二日依建築法規申報施工勘驗之建築物，鋼筋混凝土中最大水溶性氯離子含量參照八十七年六月二十五日修訂公布之 CNS 3090 檢測標準，容許值含量為 0.3 ㎏/m3。\n四、一百零四年一月十三日（含）以後依建築法規申報施工勘驗之建築物，鋼筋混凝土中最大水溶性氯離子含量參照一百零四年一月十三日修訂公布之 CNS 3090 檢測標準，容許值含量為 0.15 ㎏/m3。\n五、上開檢測資料可向建築主管機關申請，不同時期之檢測標準，互有差異，租賃雙方應自行注意。',
  },
  8: {
    content:
      '本租賃住宅（專有部分）是否曾發生兇殺、自殺、一氧化碳中毒或其他非自然死亡之情事：\n（1）於產權持有期間[deathDuring=yes]有[deathDuring=no]無曾發生上列情事。\n（2）於產權持有前\n[deathBefore=none]無上列情事。\n[deathBefore=known]知道曾發生上列情事。\n[deathBefore=unknown]不知道曾否發生上列情事。',
  },
  9: {
    content:
      '供水及排水[water=yes]是[water=no]否正常，若不正常，\n[waterHandling=repair]由出租人修繕後交屋。\n[waterHandling=tenant]由承租人修繕。\n[waterHandling=as_is]以現況交屋。\n[waterHandling=other]其他{waterHandlingOther}。',
  },
};

/**
 * 住宅租賃附件一和包租附件一，平台文字不同的地方（公告原文相同，所以不在 LEASE_CONDITION_ANNEX_DIFFERENCES）。
 * 第 4 項備註：包租附件一把公告的「住宅所有權人」改成「住宅場所管理權人」（definition.ts 的 CONDITION_ANNEX_DEVIATIONS）。
 * 住宅租賃不沿用：消防法第 2 條的管理權人是依法令或契約對場所有實際支配管理權的人，住宅出租後可能被解讀成承租人，
 * 等於把設置住宅用火災警報器的責任移給承租人，比公告不利（主控的判斷，#1338）。所以照公告寫「住宅所有權人」。包租與轉租的文字不改。
 */
export const LEASE_CONDITION_ANNEX_PLATFORM_DIFFERENCES: readonly LeaseConditionAnnexDifference[] = [
  {
    no: 4,
    part: 'remark',
    masterLease: '住宅場所管理權人',
    lease: '住宅所有權人',
    why: '消防法第 2 條的管理權人可能被解讀成承租人，等於把責任移給承租人，比公告不利；住宅租賃照公告寫「住宅所有權人」。',
  },
];

export const LEASE_CONDITION_ANNEX_ITEMS: readonly ConditionAnnexItem[] = CONDITION_ANNEX_ITEMS.map((item) => ({ ...item, ...OVERRIDES[item.no] }));

/** 一個差異：包租公告附件一的原文換成住宅租賃公告附件一的原文。`part` 是內容或備註欄。 */
export interface LeaseConditionAnnexDifference {
  no: number;
  part: 'content' | 'remark';
  masterLease: string;
  lease: string;
  /** 兩份公告為什麼不同。 */
  why: string;
}

/**
 * 包租與住宅租賃兩份公告附件一的差異，逐項列出（#1338 驗收條件 1）。lease.test.ts 用兩份公告的原文核對：
 * 包租原文套用這份清單之後要等於住宅租賃原文，漏列或多列都讓測試失敗。轉租公告的差異另見 sublease.ts。
 */
export const LEASE_CONDITION_ANNEX_DIFFERENCES: readonly LeaseConditionAnnexDifference[] = [
  { no: 3, part: 'content', masterLease: '編號：第__號車位__個', lease: '編號：第__號停車位個', why: '住宅租賃公告汽車車位寫「停車位」。' },
  { no: 3, part: 'content', masterLease: '第__層編號第__號', lease: '第__層，編號第__號', why: '住宅租賃公告機車停車位的層次後面多一個逗號。' },
  { no: 5, part: 'content', masterLease: '之情形，滲漏水處', lease: '之情形，若有，滲漏水處', why: '住宅租賃公告多「若有，」。' },
  { no: 5, part: 'content', masterLease: '。若有滲漏水處之處理', lease: '。滲漏水處之處理', why: '住宅租賃公告的處理句沒有「若有」。' },
  {
    no: 5,
    part: 'content',
    masterLease: '由出租人修繕後交屋。□以現況交屋。',
    lease: '由出租人修繕後交屋。□由承租人修繕。□以現況交屋。',
    why: '住宅租賃公告多「由承租人修繕」：雙方得約定交屋前的滲漏水由承租人修繕。',
  },
  {
    no: 6,
    part: 'content',
    masterLease: '檢測結果是否有輻射異常？□是□否；若有：□由出租人修繕後交屋。□以現況交屋。',
    lease: '檢測結果□有□無輻射異常，若有異常之處理：□由出租人改善後交屋。□由承租人改善。□以現況交屋。',
    why: '結果題改成「有、無」；處理用「改善」，並多「由承租人改善」。',
  },
  {
    no: 6,
    part: 'remark',
    masterLease: '應特別留意檢測。如欲進行改善',
    lease: '應特別留意檢測。行政院原子能委員會網站已提供「現年劑量達1毫西弗以上輻射屋查詢系統」供民眾查詢輻射屋資訊，如欲進行改善',
    why: '住宅租賃公告多一句輻射屋查詢系統的說明。',
  },
  { no: 7, part: 'content', masterLease: '做過混凝土', lease: '做過鋼筋混凝土', why: '住宅租賃公告寫「鋼筋混凝土」。' },
  {
    no: 7,
    part: 'content',
    masterLease: '；若有檢測結果：_________。',
    lease: '；若有，檢測結果：_________。□有□無超過容許值含量，若有超過之處理：□由出租人修繕後交屋。□由承租人修繕。□以現況交屋。□其他____。',
    why: '住宅租賃公告多「有無超過容許值含量」與超過時的四種處理。',
  },
  {
    no: 7,
    part: 'remark',
    masterLease:
      '一、八十四年六月三十日以前已建築完成之建築物，參照八十三年七月二十二日修訂公布之 CNS 3090 檢測標準，混凝土中最大水溶性氯離子含量(依水溶法)容許值為 0.6 ㎏/m3。二、八十四年七月一日至一百零四年一月十二日依建築法規申報施工勘驗之建築物，混凝土中最大水溶性氯離子含量參照 CNS 3090 檢測標準，容許值含量為 0.3 ㎏/m3。三、一百零四年一月十三日(含)以後依建築法規申報施工勘驗之建築物，混凝土中最大水溶性氯離子含量參照 CNS 3090 檢測標準，容許值含量為 0.15 ㎏/m3。四、上開檢測資料可向建築主管機關申請，不同時期之檢測值，互有差異，租賃雙方應自行注意。',
    lease:
      '一、八十三年七月二十一日以前，CNS3090無訂定鋼筋混凝土中最大水溶性氯離子含量(依水溶法)容許值。二、八十三年七月二十二日至八十七年六月二十四日依建築法規申報施工勘驗之建築物，參照八十三年七月二十二日修訂公布之CNS3090檢測標準，鋼筋混凝土中最大水溶性氯離子含量(依水溶法)容許值為0.6㎏/m3。三、八十七年六月二十五日至一百零四年一月十二日依建築法規申報施工勘驗之建築物，鋼筋混凝土中最大水溶性氯離子含量參照八十七年六月二十五日修訂公布之CNS3090檢測標準，容許值含量為0.3㎏/m3。四、一百零四年一月十三日(含)以後依建築法規申報施工勘驗之建築物，鋼筋混凝土中最大水溶性氯離子含量參照一百零四年一月十三日修訂公布之CNS 3090檢測標準，容許值含量為0.15㎏/m3。五、上開檢測資料可向建築主管機關申請，不同時期之檢測標準，互有差異，租賃雙方應自行注意。',
    why: '住宅租賃公告依 CNS 3090 的修訂時點分成五段，年代與容許值的分段和包租公告（108 年）不同。',
  },
  { no: 8, part: 'content', masterLease: '於產權持有前，出租人：□確認無上列情事', lease: '於產權持有前□無上列情事', why: '住宅租賃公告沒有「出租人：」與「確認」。' },
  {
    no: 9,
    part: 'content',
    masterLease: '供水及排水□是□否正常。若不正常，由□出租人□包租業負責維修。',
    lease: '供水及排水□是□否正常，若不正常，□由出租人修繕後交屋。□由承租人修繕。□以現況交屋。□其他____。',
    why: '住宅租賃的當事人是出租人與承租人；不正常時四選一，和第 5 項同一組處理方式。',
  },
];

/**
 * 和住宅租賃公告原文不同的地方。where 寫「附件一第 N 項內容」「附件一第 N 項備註」的，lease.test.ts 逐字核對。
 * 第 4 項備註不沿用包租的「住宅場所管理權人」，照公告寫「住宅所有權人」（見 LEASE_CONDITION_ANNEX_PLATFORM_DIFFERENCES），所以這裡沒有那一筆。
 */
export const LEASE_CONDITION_ANNEX_DEVIATIONS: readonly OfficialDeviation[] = [
  {
    where: '附件一第 6 項備註',
    official: '行政院原子能委員會網站',
    ours: '核能安全委員會網站',
    reason: '機關已改制為核能安全委員會（112 年 9 月 27 日）。包租與轉租的附件一已用改制後的名稱。',
  },
  {
    where: '附件一第 6 項備註',
    official: '應向行政院原子能委員會洽詢',
    ours: '應向核能安全委員會洽詢',
    reason: '同上。',
  },
  {
    where: '附件一第 3 項（沒有車位時）',
    official: '汽車停車位種類及編號：地上(下）第___層□平面式停車位□機械式停車位□其他__。（以下全項）',
    ours: '無。',
    reason:
      '公告這一項沒有「有、無」的勾選框，第二點第二款寫「車位（如無則免填）」。平台多問「有無停車位」：選「無」時這一項印「無。」，不印空白的車位欄；還沒選或選「有」時照公告印。',
  },
  {
    where: '附件一第 12 項',
    official: '附屬設備項目如下：□電視__臺……（由當事人勾選）',
    ours: '附屬設備項目如下：（由契約的設備表產生）',
    reason: '設備只在契約的設備表填一次（#1338 主控的判斷）：名稱和公告相同的勾選並帶數量，其餘放進「其他」。文字照公告，勾選與數量由設備表決定。',
  },
  {
    where: '附件一簽署欄（線上簽署）',
    official: '簽章日期：民國______年______月______日',
    ours: '簽章日期：以電子簽署完成日為準',
    reason: '契約送簽前就定稿，印不出簽署那一天，日期以電子簽署的完成日為準。紙本簽署印公告的空白日期，由簽署人填寫（conditionAnnexSigningDateLine）。和轉租附件一相同。',
  },
  {
    where: '附件一簽署欄',
    official: '出租人：＿＿＿（簽章）',
    ours: '出租人：（姓名）／Email：（電子郵件）／簽章',
    reason: '簽署欄和契約書簽署欄用同一個版面（drawSignatureBlock），簽名框的落點由版面決定。兩方與順序照公告。',
  },
];
