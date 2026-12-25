// 測試用的官方原文（#1338）：住宅租賃定型化契約應記載及不得記載事項附件三「承租人負責修繕項目及範圍確認書」。
// 來源：內政部 114 年 4 月 18 日台內地字第 1140113583 號公告修正版，內政部主管法規共用系統 https://glrs.moi.gov.tw/LawContent.aspx?id=GL000907 。
// 轉錄檔：docs/research/asset-mgmt-platform/legal-sources/lease-notice-text.md 第 316 至 343 行。主控另用官方頁的原始內容確認：
// 開頭是「承租人＿＿向出租人＿＿承租住宅」，明細表只有四個分區名稱，沒有預列設備。
// 這裡只放原文，空格與換行照原頁去掉，字不改。不得為了讓測試通過而改。和平台文字的差異登記在 repair-annex.ts 的 TENANT_REPAIR_ANNEX_DEVIATIONS。

export const OFFICIAL_LEASE_REPAIR_TITLE = '承租人負責修繕項目及範圍確認書';

export const OFFICIAL_LEASE_REPAIR_LETTER =
  '承租人向出租人承租住宅，並於民國年月日簽訂住宅租賃契約書在案，茲依本契約第點第項約定本租賃住宅由承租人負責修繕項目及範圍之確認書如附明細表。(以下僅為例示，應由租賃雙方依實際情形自行約定後確認之)';

export const OFFICIAL_LEASE_REPAIR_SIGNERS: readonly string[] = ['出租人', '承租人'];

export const OFFICIAL_LEASE_REPAIR_SIGNING_DATE = '民國年月日';

export const OFFICIAL_LEASE_REPAIR_SCHEDULE_TITLE = '承租人負責修繕項目及範圍明細表';

export const OFFICIAL_LEASE_REPAIR_DATE_LINE = '填表日期年月日';

export const OFFICIAL_LEASE_REPAIR_COLUMNS: readonly string[] = ['租賃住宅範圍', '設備或設施項目', '數量', '備註'];

export const OFFICIAL_LEASE_REPAIR_ZONES: readonly string[] = ['室外', '客餐廳及臥室', '廚房及衛浴設備', '其他'];

export const OFFICIAL_LEASE_REPAIR_NOTES: readonly string[] = [
  '1.以上修繕項目及範圍請出租人逐項說明填載，並由承租人確認；如附屬設備或設施有不及填載時，得於其他欄填載。',
  '2.設備或設施未經租賃雙方約明確認由承租人負責修繕者，除其損壞係可歸責於承租人之事由外，由出租人負責修繕。',
  '3.修繕聯絡方式：□同本契約第點出租人基本資料。□租賃住宅代管業：(1)名稱：(2)營業地址：(3)聯絡電話：(4)電子郵件信箱：□其他聯絡方式：（如有，請另行填載）',
];
