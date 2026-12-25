// 附件一「租賃標的現況確認書」的 12 項（#862、ADR-0112 決議 5）。
//
// 依內政部「住宅包租契約書範本」附件一撰寫（108 年 2 月 23 日內授中辦地字第 1080260815 號函，PDF 第 11 至 13 頁）。
// 項次就是官方的項次。文字是官方原文，差異只有 CONDITION_ANNEX_DEVIATIONS 登記的幾處，測試逐字比對。
//
// 內容的標記：`[鍵=值]` 是勾選框，選了那個值就印實心；`{鍵}` 是填寫處。改標記的鍵時把 CONDITION_ANNEX_VERSION 加一。

import type { OfficialDeviation } from '../official-forms';

/** 附件一的項目清單版本。標記的鍵或項目改動時加一，已存的內容不回溯。 */
export const CONDITION_ANNEX_VERSION = 1;

/** 一項前面多問的「有、無」。見 ConditionAnnexItem 的 gate。 */
export interface ConditionAnnexGate {
  key: string;
  label: string;
  yes: string;
  no: string;
  noneText: string;
}

export interface ConditionAnnexItem {
  /** 官方的項次。 */
  no: number;
  content: string;
  /** 備註說明欄。沒有時是空字串。 */
  remark: string;
  /**
   * 這一項前面多問的「有、無」（住宅租賃附件一第 3 項的車位，#1338）。公告沒有這個勾選框：選 `no` 時這一項印 `noneText`，
   * 沒選或選 `yes` 時照公告印。勾選鍵是 `key`，值是 yes 或 no。
   */
  gate?: ConditionAnnexGate;
}

/** 第 12 項列出的附屬設備與單位，順序照官方。沒有單位的項目不填數量。 */
export const CONDITION_ANNEX_EQUIPMENT: readonly { name: string; unit: string }[] = [
  { name: '電視', unit: '臺' },
  { name: '電視櫃', unit: '件' },
  { name: '沙發', unit: '組' },
  { name: '茶几', unit: '件' },
  { name: '餐桌（椅）', unit: '組' },
  { name: '鞋櫃', unit: '件' },
  { name: '窗簾', unit: '組' },
  { name: '燈飾', unit: '件' },
  { name: '冰箱', unit: '臺' },
  { name: '洗衣機', unit: '臺' },
  { name: '書櫃', unit: '件' },
  { name: '床組（頭）', unit: '件' },
  { name: '衣櫃', unit: '組' },
  { name: '梳妝台', unit: '件' },
  { name: '書桌椅', unit: '組' },
  { name: '餐桌椅', unit: '組' },
  { name: '置物櫃', unit: '件' },
  { name: '電話', unit: '具' },
  { name: '保全設施', unit: '組' },
  { name: '微波爐', unit: '臺' },
  { name: '洗碗機', unit: '臺' },
  { name: '冷氣', unit: '臺' },
  { name: '排油煙機', unit: '件' },
  { name: '流理台', unit: '件' },
  { name: '瓦斯爐', unit: '臺' },
  { name: '熱水器', unit: '臺' },
  { name: '天然瓦斯', unit: '' },
];

const equipmentContent = [
  ...CONDITION_ANNEX_EQUIPMENT.map(({ name, unit }) => `[equipment:${name}=on]${name}${unit ? `{equipment:${name}}${unit}` : ''}`),
  '[equipment:other=on]其他{equipment:other}。',
].join('');

const feeContent = (choice: string) =>
  `[${choice}=monthly]月繳新臺幣{${choice}Monthly}元[${choice}=quarterly]季繳新臺幣{${choice}Quarterly}元[${choice}=yearly]年繳新臺幣{${choice}Yearly}元[${choice}=other]其他{${choice}Other}。`;

export const CONDITION_ANNEX_ITEMS: readonly ConditionAnnexItem[] = [
  {
    no: 1,
    content:
      '[unregistered=yes]有[unregistered=no]無包括未登記之改建、增建、加建、違建部分：\n[unregisteredFirst=on]壹樓{unregisteredFirstArea}平方公尺[unregisteredFloor=on]{unregisteredFloorNo}樓{unregisteredFloorArea}平方公尺。\n[unregisteredRoof=on]頂樓{unregisteredRoofArea}平方公尺。\n[unregisteredOther=on]其他處所：{unregisteredOtherPlace}{unregisteredOtherArea}平方公尺。',
    remark:
      '若為違建（未依法申請增、加建之建物），出租人應確實加以說明，使承租人得以充分認知此範圍之建物隨時有被拆除之虞或其他危險。',
  },
  {
    no: 2,
    content: '建物型態：{buildingType}。\n建物現況格局：{rooms}房（間、室）{halls}廳{baths}衛[partition=yes]有[partition=no]無隔間。',
    remark:
      '一、建物型態：\n（一）一般建物：單獨所有權無共有部分（包括獨棟、連棟、雙併等）。\n（二）區分所有建物：公寓（五樓含以下無電梯）、透天厝、店面（店鋪）、辦公商業大樓、住宅或複合型大樓（十一層含以上有電梯）、華廈（十層含以下有電梯）、套房（一房、一廳、一衛）等。\n（三）其他特殊建物：如工廠、廠辦、農舍、倉庫等型態。\n二、現況格局（例如：房間、廳、衛浴數，有無隔間）。',
  },
  {
    no: 3,
    content:
      '汽車停車位種類及編號：\n地上（下）第{carLevel}層[carType=flat]平面式停車位[carType=mechanical]機械式停車位[carType=other]其他{carTypeOther}。\n編號：第{carNo}號車位{carCount}個，[carDeed=yes]有[carDeed=no]無獨立權狀。\n[carPlan=yes]有[carPlan=no]無檢附分管協議及圖說。\n機車停車位：地上（下）第{scooterLevel}層編號第{scooterNo}號車位{scooterCount}個或其位置示意圖。',
    remark: '',
  },
  {
    no: 4,
    content:
      '[smokeAlarm=yes]有[smokeAlarm=no]無住宅用火災警報器。\n[fireEquipment=yes]有[fireEquipment=no]無其他消防設施，若有，項目：（1）{fireEquipment1}（2）{fireEquipment2}（3）{fireEquipment3}。\n[fireInspection=yes]有[fireInspection=no]無定期辦理消防安全檢查。',
    remark: '非屬應設置火警自動警報設備之住宅場所管理權人應依消防法第六條第五項規定設置及維護住宅用火災警報器。',
  },
  {
    no: 5,
    content:
      '[leak=yes]有[leak=no]無滲漏水之情形，滲漏水處：{leakPlace}。\n若有滲漏水處之處理：\n[leakHandling=repair]由出租人修繕後交屋。\n[leakHandling=as_is]以現況交屋。\n[leakHandling=other]其他{leakHandlingOther}。',
    remark: '',
  },
  {
    no: 6,
    content:
      '[radiationTest=yes]有[radiationTest=no]無曾經做過輻射屋檢測？\n若有，請檢附檢測證明文件。\n檢測結果是否有輻射異常？[radiationAbnormal=yes]是[radiationAbnormal=no]否；若有：\n[radiationHandling=repair]由出租人修繕後交屋。\n[radiationHandling=as_is]以現況交屋。\n[radiationHandling=other]其他{radiationHandlingOther}。',
    remark:
      '七十一年至七十三年領得使用執照之建築物，應特別留意檢測。如欲進行改善，應向核能安全委員會洽詢技術協助。',
  },
  {
    no: 7,
    content:
      '[chlorideTest=yes]有[chlorideTest=no]無曾經做過混凝土中水溶性氯離子含量檢測（例如海砂屋檢測事項）；若有檢測結果：{chlorideResult}。',
    remark:
      '一、八十四年六月三十日以前已建築完成之建築物，參照八十三年七月二十二日修訂公布之 CNS 3090 檢測標準，混凝土中最大水溶性氯離子含量（依水溶法）容許值為 0.6 ㎏/m3。\n二、八十四年七月一日至一百零四年一月十二日依建築法規申報施工勘驗之建築物，混凝土中最大水溶性氯離子含量參照 CNS 3090 檢測標準，容許值含量為 0.3 ㎏/m3。\n三、一百零四年一月十三日（含）以後依建築法規申報施工勘驗之建築物，混凝土中最大水溶性氯離子含量參照 CNS 3090 檢測標準，容許值含量為 0.15 ㎏/m3。\n四、上開檢測資料可向建築主管機關申請，不同時期之檢測值，互有差異，租賃雙方應自行注意。',
  },
  {
    no: 8,
    content:
      '本租賃住宅（專有部分）是否曾發生兇殺、自殺、一氧化碳中毒或其他非自然死亡之情事：\n（1）於產權持有期間[deathDuring=yes]有[deathDuring=no]無曾發生上列情事。\n（2）於產權持有前，出租人：\n[deathBefore=none]確認無上列情事。\n[deathBefore=known]知道曾發生上列情事。\n[deathBefore=unknown]不知道曾否發生上列情事。',
    remark: '',
  },
  {
    no: 9,
    content: '供水及排水[water=yes]是[water=no]否正常。若不正常，由[waterRepair=lessor]出租人[waterRepair=operator]包租業負責維修。',
    remark: '',
  },
  {
    no: 10,
    content:
      '[bylaws=yes]有[bylaws=no]無公寓大廈規約或其他住戶應遵行事項；若有，[bylawsAttached=yes]有[bylawsAttached=no]無檢附規約或其他住戶應遵行事項。',
    remark: '',
  },
  {
    no: 11,
    content: `[committee=yes]有[committee=no]無管理委員會統一管理，若有租賃住宅管理費為${feeContent('managementFee')}\n停車位管理費為${feeContent('parkingFee')}\n[arrears=yes]有[arrears=no]無積欠租賃住宅、停車位管理費；若有，新臺幣{arrearsAmount}元。`,
    remark: '停車位管理費以清潔費名義收取者亦同。',
  },
  { no: 12, content: `附屬設備項目如下：\n${equipmentContent}`, remark: '' },
];

/** 和官方原文不同的地方。備註的兩處是機關改制或法律修正之後的現行文字。 */
export const CONDITION_ANNEX_DEVIATIONS: readonly OfficialDeviation[] = [
  {
    where: '附件一第 4 項備註',
    official: '住宅所有權人',
    ours: '住宅場所管理權人',
    reason: '消防法第 6 條第 5 項現行條文的義務人是住宅場所之管理權人。',
  },
  {
    where: '附件一第 6 項備註',
    official: '行政院原子能委員會',
    ours: '核能安全委員會',
    reason: '機關已改制。內政部 113 年 11 月 21 日修正的住宅轉租契約書範本附件一用核能安全委員會。',
  },
  { where: '附件一簽署欄', official: '簽章日期：＿年＿月＿日', ours: '簽章日期：以電子簽署完成日為準', reason: '範本 v4。日期以電子簽署的完成日為準。紙本簽署時印官方的空白日期（conditionAnnexSigningDateLine）。' },
  {
    where: '附件一簽署欄（範本 v5 起，線上簽署）',
    official: '簽章日期：＿年＿月＿日',
    ours: '簽章日期：以租賃雙方完成電子簽署之日（簽約日）為準',
    reason: '#1315：和契約書同一個簽約日。線上簽署的簽約日是租賃雙方完成電子簽署之日（#845 主控的決定），契約在送簽前就定稿，印不出那一天（contract-date.ts 的 conditionAnnexSigningLine）。',
  },
  {
    where: '附件一簽署欄（範本 v5 起，紙本簽署）',
    official: '簽章日期：＿年＿月＿日',
    ours: '簽章日期：（印契約書的立約日）',
    reason: '#1315：官方留空白由簽署人填寫。紙本簽署由業者填立約日，契約書與三份附件印同一天，同一份契約只有一個生效依據。',
  },
];
