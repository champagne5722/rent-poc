// 住宅轉租契約書的附件一「租賃標的現況確認書」（#1318）。純資料，沒有 fs，client 端也能引用。
//
// 依內政部「住宅轉租定型化契約應記載及不得記載事項」附件一撰寫（113 年 11 月 21 日台內地字第 1130266382 號公告修正，PDF 第 11 至 13 頁）。
// 應記載事項第十一點第五款：包租業應製作現況確認書（如附件一），並於簽訂本契約時，以該確認書及本契約向承租人解說。
// 和包租契約書範本的附件一（definition.ts）共用填寫畫面、內容形狀與檢核。兩份公告不同的地方列在 CONDITION_ANNEX_VARIANT_DIFFERENCES，
// 項目的鍵相同，所以包租契約已填的現況能帶入轉租（index.ts 的 subleaseConditionAnnexOf）。
// 內容的標記寫法同 definition.ts：`[鍵=值]` 是勾選框，`{鍵}` 是填寫處。

import type { OfficialDeviation } from '../official-forms';
import type { TemplateBinding } from '../types';
import { CONDITION_ANNEX_DEVIATIONS, CONDITION_ANNEX_ITEMS, type ConditionAnnexItem } from './definition';

/** 住宅轉租契約書範本從這個版本起附上附件一（#1318）。v3 以下的合約維持平台自訂的現況確認附件（status-annex），內容與版面不變（ADR-0005）。 */
export const SUBLEASE_CONDITION_ANNEX_SINCE_VERSION = 4;

/** 這份轉租合約是否附附件一。不引用 contract-clauses 的 boundTemplateVersion，附件的模組才不會帶進條文庫：沒有綁版本是 v1。 */
export function usesSubleaseConditionAnnex(binding: TemplateBinding): boolean {
  return (binding.templateVersion ?? 1) >= SUBLEASE_CONDITION_ANNEX_SINCE_VERSION;
}

/** 簽章欄的三方，照公告的順序。 */
export const SUBLEASE_CONDITION_ANNEX_SIGNERS: readonly string[] = ['包租業', '租賃住宅管理人員', '承租人'];

/** 和包租附件一不同的項目。其餘項目的內容與備註和包租的一字不差，直接沿用。 */
const OVERRIDES: Readonly<Record<number, Partial<ConditionAnnexItem>>> = {
  1: {
    remark: '若為違建（未依法申請增、加建之建物），包租業應確實加以說明，使承租人得以充分認知此範圍之建物隨時有被拆除之虞或其他危險。',
  },
  3: {
    content:
      '汽車停車位種類及編號：\n地上（下）第{carLevel}層[carType=flat]平面式停車位[carType=mechanical]機械式停車位[carType=other]其他{carTypeOther}。\n編號：第{carNo}號車位{carCount}個，[carDeed=yes]有[carDeed=no]無獨立權狀。\n[carPlan=yes]有[carPlan=no]無檢附分管協議及圖說。\n機車停車位：地上（下）第{scooterLevel}層，編號第{scooterNo}號車位{scooterCount}個或其位置示意圖。',
  },
  4: {
    remark: '非屬應設置火警自動警報設備之住宅所有權人應依消防法第六條第五項規定設置及維護住宅用火災警報器。',
  },
  5: {
    content:
      '[leak=yes]有[leak=no]無滲漏水之情形，滲漏水處：{leakPlace}。\n若有滲漏水處之處理：\n[leakHandling=repair]由包租業修繕後交屋。\n[leakHandling=as_is]以現況交屋：\n[leakHandling=other]其他{leakHandlingOther}。',
  },
  6: {
    content:
      '[radiationTest=yes]有[radiationTest=no]無曾經做過輻射屋檢測？\n若有，請檢附檢測證明文件。\n檢測結果是否有輻射異常？[radiationAbnormal=yes]是[radiationAbnormal=no]否；若有：\n[radiationHandling=repair]由包租業修繕後交屋。\n[radiationHandling=as_is]以現況交屋：\n[radiationHandling=other]其他{radiationHandlingOther}。',
  },
  8: {
    content:
      '本租賃住宅（專有部分）是否曾發生兇殺、自殺、一氧化碳中毒或其他非自然死亡之情事：\n（1）包租業確認原出租人於產權持有期間[deathDuring=yes]有[deathDuring=no]無曾發生上列情事。\n（2）於產權持有前，包租業確認原出租人：\n[deathBefore=none]無上列情事。\n[deathBefore=known]知道曾發生上列情事。\n[deathBefore=unknown]不知道曾否發生上列情事。',
  },
  9: {
    content: '供水及排水[water=yes]是[water=no]否正常。若不正常，由[waterRepair=operator]包租業[waterRepair=lessee]承租人負責維修。',
  },
};

export const SUBLEASE_CONDITION_ANNEX_ITEMS: readonly ConditionAnnexItem[] = CONDITION_ANNEX_ITEMS.map((item) => ({ ...item, ...OVERRIDES[item.no] }));

/** 範本 v4 印的 12 項，已凍結（ADR-0005）。第 4 項備註沿用包租附件一的「住宅場所管理權人」，其他和 v5 起的相同（#1319）。 */
export const SUBLEASE_CONDITION_ANNEX_V4_ITEMS: readonly ConditionAnnexItem[] = SUBLEASE_CONDITION_ANNEX_ITEMS.map((item) =>
  item.no === 4 ? { ...item, remark: CONDITION_ANNEX_ITEMS.find((master) => master.no === 4)!.remark } : item,
);

/** 這份轉租合約的附件一印哪一版的文字：v4 是已凍結的 `sublease_v4`，v5 起是 `sublease`。 */
export function subleaseConditionAnnexTextOf(binding: TemplateBinding): 'sublease' | 'sublease_v4' {
  return binding.templateVersion === SUBLEASE_CONDITION_ANNEX_SINCE_VERSION ? 'sublease_v4' : 'sublease';
}

/** 簽署欄印的順序，照公告：包租業、租賃住宅管理人員、承租人。PDF（pdf-sublease-condition-annex.ts）與平台放的簽名框（annex-signature-fields.ts）用同一份。 */
export const SUBLEASE_CONDITION_ANNEX_PRINT_ORDER = ['party_a', 'practitioner', 'party_b'] as const;

/**
 * 包租業的填寫要重新約定、不從包租契約帶入的鍵：誰修繕、誰維修。包租契約是出租人與包租業的約定，轉租契約是包租業與承租人的約定，
 * 同一個值在兩份文件指的是不同的人。其他鍵是屋況的事實，照包租契約帶入，業者能改。
 */
export const SUBLEASE_AGREEMENT_KEYS: readonly string[] = ['leakHandling', 'leakHandlingOther', 'radiationHandling', 'radiationHandlingOther', 'waterRepair'];

/** 一個差異：包租公告附件一的原文換成轉租公告附件一的原文。`part` 是內容或備註欄。 */
export interface ConditionAnnexVariantDifference {
  no: number;
  part: 'content' | 'remark';
  masterLease: string;
  sublease: string;
  /** 兩份公告為什麼不同。 */
  why: string;
}

/**
 * 包租與轉租兩份公告附件一的差異，逐項列出（#1318 驗收條件 2）。sublease.test.ts 用兩份公告的原文核對：
 * 包租原文套用這份清單之後要等於轉租原文，漏列或多列都讓測試失敗。
 */
export const CONDITION_ANNEX_VARIANT_DIFFERENCES: readonly ConditionAnnexVariantDifference[] = [
  { no: 1, part: 'remark', masterLease: '出租人應確實加以說明', sublease: '包租業應確實加以說明', why: '轉租契約由包租業向承租人說明。' },
  { no: 3, part: 'content', masterLease: '第__層編號第__號', sublease: '第__層，編號第__號', why: '轉租公告機車停車位的層次後面多一個逗號。' },
  { no: 5, part: 'content', masterLease: '由出租人修繕後交屋。□以現況交屋。', sublease: '由包租業修繕後交屋。□以現況交屋：', why: '轉租契約交屋的是包租業；轉租公告「以現況交屋」後面是冒號。' },
  { no: 6, part: 'content', masterLease: '由出租人修繕後交屋。□以現況交屋。', sublease: '由包租業修繕後交屋。□以現況交屋：', why: '同第 5 項。' },
  { no: 6, part: 'remark', masterLease: '行政院原子能委員會', sublease: '核能安全委員會', why: '包租公告是 108 年版，轉租公告 113 年修正時已用改制後的機關名稱。' },
  { no: 8, part: 'content', masterLease: '(1)於產權持有期間', sublease: '(1)包租業確認原出租人於產權持有期間', why: '轉租契約由包租業確認原出租人（屋主）的情形。' },
  { no: 8, part: 'content', masterLease: '於產權持有前，出租人：□確認無上列情事', sublease: '於產權持有前，包租業確認原出租人：□無上列情事', why: '同上。' },
  { no: 9, part: 'content', masterLease: '由□出租人□包租業負責維修', sublease: '由□包租業□承租人負責維修', why: '轉租契約的當事人是包租業與承租人。' },
];

/**
 * 和轉租公告原文不同的地方（範本 v5 起）。where 寫「附件一第 N 項內容」「附件一第 N 項備註」的，sublease.test.ts 逐字核對。
 */
export const SUBLEASE_CONDITION_ANNEX_DEVIATIONS: readonly OfficialDeviation[] = [
  {
    where: '附件一簽署欄（線上簽署）',
    official: '簽章日期：＿年＿月＿日',
    ours: '簽章日期：以電子簽署完成日為準',
    reason: '轉租契約送簽前就定稿，印不出簽署那一天，日期以電子簽署的完成日為準。紙本簽署印公告的空白日期，由簽署人填寫（conditionAnnexSigningDateLine）。',
  },
  {
    where: '附件一簽署欄',
    official: '包租業：＿＿＿（簽章）',
    ours: '包租業：（姓名）／Email：（電子郵件）／簽章',
    reason: '簽署欄和契約書簽署欄用同一個版面（drawSignatureBlock），簽名框的落點由版面決定。三方與順序照公告。',
  },
];

/** 範本 v4 的差異：多第 4 項備註的用詞，和包租附件一同一條（definition.ts 的 CONDITION_ANNEX_DEVIATIONS）。v5 起改回公告原文（#1319）。 */
export const SUBLEASE_CONDITION_ANNEX_V4_DEVIATIONS: readonly OfficialDeviation[] = [
  ...CONDITION_ANNEX_DEVIATIONS.filter((d) => d.where === '附件一第 4 項備註'),
  ...SUBLEASE_CONDITION_ANNEX_DEVIATIONS,
];
