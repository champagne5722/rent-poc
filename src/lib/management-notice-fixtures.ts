// 委託管理範本 v3 的測試資料（MIL-238）。條文、欄位檢核、PDF 與合約類型的測試共用，不在正式程式碼裡引用。

import type { MandateItem } from './mandate-schedule';
import { defaultManagementStatusAnnex, type StatusAnnex } from './status-annex';
import type { ManagementContractFields } from './types';

/** 委託標的清單：兩個租賃單位，委託範圍是固定的修繕與點交加勾選的收租與押金管理。 */
export const NOTICE_ITEMS: MandateItem[] = [
  { propertyId: '7', propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號 5 樓', scopes: ['rent_collection', 'deposit_management', 'repair', 'handover'] },
  { propertyId: '9', propertyName: '大安套房', propertyAddress: '台北市大安區和平東路 2 號 3 樓', scopes: ['rent_collection', 'deposit_management', 'repair', 'handover'] },
];

/** 現況確認書全部填完：每項「正常」，有瑕疵的項目要有備註。 */
export function filledManagementAnnex(): StatusAnnex {
  const annex = defaultManagementStatusAnnex();
  return { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const, note: '' })) };
}

/** 範本 v5 起的備註內容（#1313）：選「已記載」的項目必須寫出公告要求的內容。 */
const RECORDED_NOTES: Record<string, string> = {
  layout: '三房兩廳一衛，格局方正，客廳面向南側',
  parking: '地下一樓平面式汽車車位，編號 B1-23，有獨立權狀',
  bylaws: '規約禁止飼養大型犬，垃圾須於每晚八點後投放',
  fees: '管理費每月新臺幣 1,800 元，停車位管理費每月新臺幣 500 元',
  equipment: '冷氣二台、冰箱一台、洗衣機一台、熱水器一台',
};

/** 現況確認書全部填完，選「已記載」的項目都寫了內容。範本 v5 的測試用。 */
export function filledManagementAnnexWithContent(): StatusAnnex {
  const annex = defaultManagementStatusAnnex();
  return { ...annex, rows: annex.rows.map((row) => ({ ...row, status: 'normal' as const, note: RECORDED_NOTES[row.id] ?? '' })) };
}

/** 契約全文的交付日（合約的 review_delivered_on，MIL-242）。條文與 PDF 的測試用它。不在 `fields` 裡。 */
export const NOTICE_REVIEW_DELIVERED_ON = '2026-12-20';

/** 委託人本人選過的電子通知同意（#1321）。party 編號與時間是示意值。 */
export const NOTICE_MANDATOR_CHOICE = { email: true, platform: true, textVersion: 1, partyId: '01JTESTMANDATOR00000000000', chosenAt: '2026-12-19T02:00:00.000Z' };

/** 範本 v3、單獨所有、全部欄位填完的委託管理合約。 */
export const NOTICE_FIELDS: ManagementContractFields = {
  mandatorName: '陳屋主',
  mandatorEmail: 'owner@example.com',
  mandataryName: '王建國',
  mandataryEmail: 'wang@beichen.example.com',
  termStart: '2027-01-01',
  termEnd: '2027-12-31',
  feeMode: 'rent_percentage',
  feeValue: 8,
  extra: '',
  templateId: 'management-agreement',
  templateVersion: 3,
  clauses: [],
  mandatorContact: { registeredAddress: '新北市板橋區文化路 3 號', mailingAddress: '台北市中山區南京東路 4 號', phone: '0912-345-678' },
  mandatary: {
    entityName: '北辰租賃住宅管理股份有限公司',
    representative: '林代表',
    taxId: '12345678',
    licenseNo: '北市租管字第 0001 號',
    registeredAddress: '台北市大安區復興南路 5 號',
    phone: '02-2345-6789',
  },
  manager: {
    name: '陳怡君',
    certificateNo: '(110)租管證字第 000123 號',
    mailingAddress: '台北市大安區復興南路 5 號',
    phone: '02-2345-6790',
    email: 'manager@beichen.example.com',
  },
  units: {
    '7': {
      buildingNo: '信義段一小段 123 建號',
      rightsScope: { kind: 'whole' },
      platformVerified: true,
      lotNo: '信義段一小段 45 地號',
      hasEncumbrance: false,
      hasSeizure: false,
      range: 'whole',
      totalArea: 58.2,
      mainBuilding: '五層 45.5 平方公尺，用途住家',
      accessoryBuilding: '陽台 6.5 平方公尺',
      commonPart: '信義段一小段 124 建號，權利範圍十分之一，持分面積 6.2 平方公尺',
      hasParking: true,
      parkingCars: 1,
      parkingMotorcycles: 0,
    },
    '9': {
      buildingNo: '大安段二小段 88 建號',
      rightsScope: { kind: 'whole' },
      platformVerified: true,
      lotNo: '大安段二小段 12 地號',
      hasEncumbrance: true,
      encumbranceKinds: '抵押權',
      hasSeizure: false,
      range: 'part',
      rangeNote: '三樓主臥室一間，面積 12 平方公尺',
      hasParking: false,
    },
  },
  managementTerms: {
    reviewDays: 5,
    feePeriodMonths: 1,
    feePayDay: 10,
    feePayMethods: ['deduct_from_rent', 'transfer'],
    feeBankName: '第一銀行信義分行',
    feeAccountName: '陳屋主',
    feeAccountNo: '123-45-678901',
    optionalItems: ['rent_collection', 'deposit_collection', 'deposit_management'],
    rentDeliveryNote: '每月十五日前匯入委託人指定帳戶',
    depositDeliveryNote: '收受後三日內匯入委託人指定帳戶',
    dunningDays: 5,
    deliveryDays: 15,
    // 委託人本人選過（#1321）：選的人、時間與文字版本由資料庫寫，這裡是寫完的樣子
    electronicNotice: { mandator: NOTICE_MANDATOR_CHOICE, mandatary: { email: true, platform: false } },
  },
  statusAnnex: filledManagementAnnex(),
};

/** 範本 v3、兩個租賃單位都是共有（出面簽約的是持分二分之一的共有人）。 */
export const NOTICE_FIELDS_CO_OWNED: ManagementContractFields = {
  ...NOTICE_FIELDS,
  units: {
    '7': { ...NOTICE_FIELDS.units?.['7'], rightsScope: { kind: 'share', num: 1, den: 2 } },
    '9': { ...NOTICE_FIELDS.units?.['9'], rightsScope: { kind: 'whole' } },
  },
};

/** 已指派的管理人員，簽署欄印姓名、稱謂與執業主體。 */
export const NOTICE_PRACTITIONERS = {
  'management.managed.practitioner': {
    name: '陳怡君',
    title: '租賃住宅管理人員',
    entityName: '北辰租賃住宅管理股份有限公司',
  },
};

/**
 * 範本 v5（#1313）、單獨所有、全部欄位填完。
 * 大安套房沒有附屬建物與共有部分：留空，條文印「無」，不擋送簽。
 */
export const NOTICE_FIELDS_V5: ManagementContractFields = {
  ...NOTICE_FIELDS,
  templateVersion: 5,
  units: {
    ...NOTICE_FIELDS.units,
    '9': {
      ...NOTICE_FIELDS.units?.['9'],
      totalArea: 32.5,
      mainBuilding: '三層 32.5 平方公尺，用途住家',
    },
  },
  statusAnnex: filledManagementAnnexWithContent(),
};
