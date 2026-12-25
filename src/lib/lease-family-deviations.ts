// 包租契約書 v6 與轉租契約書 v5 的條文，和公告原文不同的地方（#1316、#1317）。
//
// 測試把公告原文套用這些差異之後，和空白草稿的條文逐字比對（去掉空白、底線與勾選與否），
// 所以沒有登記在這裡的差異會讓測試失敗（lease-family-agreed-clauses.test.ts）。
// 涵蓋的條次：由雙方選的條文（#1316）是包租第三、五、六、七、九、十三、二十、二十一條與轉租第四、六、七、十、十四、二十一、二十二條；
// 租賃標的（#1317）是包租第一條與轉租第二條。
// 有填寫時才出現的寫法在 LEASE_FAMILY_FILLING_RULES，空白草稿不受影響。
// 其他條次的文字不變，附件的差異登記在 master-lease-annex/。只有資料，client 端也能引用。

import { LEASE_NOTICE_FILLING_RULES, POINT_TO_ARTICLE_WHERE } from './lease-notice/deviations';
import { MASTER_LEASE_ADDITIONS } from './master-lease-clauses';
import type { OfficialDeviation } from './official-forms';

const POINT_TO_ARTICLE: OfficialDeviation = {
  where: POINT_TO_ARTICLE_WHERE,
  official: '第Ｘ點',
  ours: '第Ｘ條',
  reason: '契約的條次就是公告的點次，條文內引用的點次改寫成條次。',
};

const monthlyRent = (where: string): OfficialDeviation => ({
  where,
  official: '每期應繳納    個月租金',
  ours: '每期應繳納1個月租金',
  reason: '平台的收租排程是每月一期，契約只做月繳（和住宅租賃契約書相同的假設，lease-payment-terms/terms.ts 的 RENT_MONTHS_PER_PERIOD）。「□期」照公告印空白的勾選框，不提供選擇。',
});
const otherFees = (where: string): OfficialDeviation => ({
  where,
  official: '其他費用及其支付方式：。',
  ours: '其他費用及其支付方式：無。',
  reason: '沒有約定其他費用時印「無」，避免留白事後被補字。有約定時印填寫的內容。',
});
const otherTaxes = (where: string): OfficialDeviation => ({
  where,
  official: '其他稅費及其支付方式：。',
  ours: '其他稅費及其支付方式：無。',
  reason: '沒有約定其他稅費時印「無」，避免留白事後被補字。有約定時印填寫的內容。',
});

const doorplate = (where: string): OfficialDeviation => ({
  where,
  official: '門牌__縣(市)__鄉（鎮、市、區）__街（路）__段__巷__弄__號__樓之',
  ours: '門牌：',
  reason: '物件的地址是一整行文字，不拆成縣市、街路與門牌號，內容和公告相同，只有格式不同（和住宅租賃契約書相同，#1337 主控的判斷 1.1）。',
});

export const MASTER_LEASE_AGREED_DEVIATIONS: readonly OfficialDeviation[] = [
  POINT_TO_ARTICLE,
  doorplate('第一點'),
  monthlyRent('第三點'),
  otherFees('第五點'),
  otherTaxes('第六點'),
  {
    where: '第二十一點',
    official: '前項後段第  款之效力及於保證人。',
    ours: `前項後段第  款之效力及於保證人。${MASTER_LEASE_ADDITIONS[0].ours}其他約定事項：無。`,
    reason: '火災警報器的分工是範本 v4 起增加的文字（master-lease-clauses.ts 的 MASTER_LEASE_ADDITIONS）。草稿的「其他約定事項」印在這一條的最後，不另成一條，條次才和公告的點次相同。',
  },
];

export const SUBLEASE_AGREED_DEVIATIONS: readonly OfficialDeviation[] = [
  POINT_TO_ARTICLE,
  doorplate('第二點'),
  monthlyRent('第四點'),
  {
    where: '第六點',
    official: '□由承租人負擔□以用電度數計費者',
    ours: '□由承租人負擔。□以用電度數計費者',
    reason: '公告的電費「由承租人負擔」少一個句號，補上後和其他四項費用的寫法相同，文義不變。',
  },
  otherFees('第六點'),
  otherTaxes('第七點'),
  {
    where: '第二十二點',
    official: '前項第  款之效力及於保證人。',
    ours: '前項第  款之效力及於保證人。本契約之約定，不影響承租人依法申報租賃費用支出及申請租金補貼之權利。其他約定事項：無。',
    reason: '第二段正面寫出不得記載事項第三點與第十點的相反約定，更早的範本版本就有。草稿的「其他約定事項」印在這一條的最後，不另成一條，條次才和公告的點次相同。',
  },
];

/**
 * 租賃標的有填寫時才出現的寫法（#1317）。寫法和住宅租賃契約書相同，只有基地坐落的句號不同：
 * 兩份公告的「地號」後面沒有句號。住宅租賃的說明在 LEASE_NOTICE_FILLING_RULES，這裡只換點次與那一筆。
 */
const premisesFillingRules = (where: string): readonly OfficialDeviation[] =>
  LEASE_NOTICE_FILLING_RULES.map((rule) => ({ ...rule, where, official: rule.official.replace('地號。)', '地號)'), ours: rule.ours.replace('地號。）', '地號）') }));

/** 有填寫時才出現的寫法。測試確認每一筆的 `official` 在公告原文裡，`ours` 印在填好的條文裡。 */
export const LEASE_FAMILY_FILLING_RULES: Readonly<Record<'master_lease' | 'sublease', readonly OfficialDeviation[]>> = {
  master_lease: premisesFillingRules('第一點'),
  sublease: premisesFillingRules('第二點'),
};
