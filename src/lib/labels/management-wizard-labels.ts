// 建約精靈第 ② 步的委託管理契約欄位文字（MIL-212 畫面段甲，範本 v3，MIL-238）。
// 法定稱謂取自 TERMS，委託管理項目的名稱取自 management-notice.ts 的常數，不在這裡重寫。
// 畫面不印「甲方」「乙方」。

import { isReservedEmail } from '../auth/reserved-email';
import { MANAGEMENT_OPTIONAL_ITEMS } from '../management-notice';
import { TERMS } from './index';
import type { ManagementFeePayMethod } from '../types';

export const MANAGEMENT_WIZARD_CARDS = {
  parties: '雙方',
  partiesGroup: '當事人',
  mandatary: `${TERMS.mandatary}與管理人員`,
  mandatorContact: `${TERMS.mandator}填寫的資料`,
  term: '委託期間與報酬',
  feePayment: '報酬的給付',
  items: '委託管理項目',
  units: '委託標的的標示與範圍',
  delivery: '催收與交付',
  notice: '電子通知與其他約定',
  statusAnnex: '委託管理標的現況確認書',
  mandateList: '委託標的清單',
} as const;

/** 受託人是執業主體時，姓名與 Email 由下方選定的當事人簽署人帶入。原本寫在執業人員指派區的上方，搬到欄位的提示（#261）。 */
export const MANDATARY_LOCKED_HINT = `${TERMS.mandatary}是執業主體，姓名與 Email 由下方選定的當事人簽署人帶入。`;

export const PLATFORM_FILLED_TAG = '由平台帶入';
/** 委託人姓名與 Email 由申請帶入，伺服器鎖住，業者不能改。 */
export const MANDATOR_LOCKED_HINT = '由申請帶入，不能修改';
export const PLATFORM_NOT_FILLED = '尚未帶入';
export const PLATFORM_FILLED_HINT = '這一欄由平台依登錄資料與已核對的所有權部帶入，不能在這裡改。';

/** 受託人欄位的名稱，前面接受託人稱謂，與送簽前缺漏清單的用字一致。 */
export const MANDATARY_FIELD_LABELS = {
  entityName: '公司名稱',
  taxId: '統一編號',
  licenseNo: '登記證字號',
  representative: '代表人姓名',
  registeredAddress: '營業地址',
  phone: '聯絡電話',
} as const;

/** 管理人員欄位的名稱，前面接 MANAGER_TITLE，與送簽前缺漏清單的用字一致。 */
export const MANAGER_TITLE = '租賃住宅管理人員';
export const MANAGER_FIELD_LABELS = {
  name: '姓名',
  certificateNo: '證書字號',
  email: '電子郵件信箱',
  mailingAddress: '通訊地址',
  phone: '聯絡電話',
} as const;

export const MANDATOR_CONTACT_FIELD_LABELS = {
  registeredAddress: '戶籍地址',
  mailingAddress: '通訊地址',
  phone: '聯絡電話',
} as const;

/** 業者端精靈顯示委託人填寫狀態的文字。 */
export const MANDATOR_CONTACT_STATUS = {
  filled: '已填寫',
  empty: '尚未填寫',
  emptyHint: '尚未填寫。平台建立草稿時會自動寄站內通知給屋主，屋主在資產總覽的這個案件填寫',
  readonlyHint: `這三項只由${TERMS.mandator}自己填。${TERMS.mandatary}唯讀，契約條文會印出這三項。`,
  notFilled: '（未填）',
} as const;

/** 送簽被擋時，提示業者請委託人到平台填寫。 */
export const MANDATOR_CONTACT_REQUIRED_NOTICE = `請${TERMS.mandator}到平台填寫`;

/**
 * 委託人是代辦帳號（email 是保留網域，MIL-258）時，沒有人能登入填寫。三項在代辦確認頁由屋主填，
 * 缺的舊申請由業者請屋主用補填連結補填（MIL-265）。業者不能代填。
 */
export const MANDATOR_CONTACT_PROXY_REQUIRED_NOTICE = `${TERMS.mandator}是代辦帳號，請屋主補填`;
export const MANDATOR_CONTACT_PROXY_EMPTY_HINT =
  '尚未填寫。委託人是代辦帳號，沒有人能登入填寫。請到「申請」列表，在這份代辦申請的列按「屋主聯絡資料」，請屋主補填';

/** 從合約欄位讀委託人的 email。只有委託管理合約有這個欄位，其他類型回 undefined。 */
export function mandatorEmailOf(fields: object): string | undefined {
  const email = (fields as { mandatorEmail?: unknown }).mandatorEmail;
  return typeof email === 'string' ? email : undefined;
}

/** 依委託人的 email 選提示。代辦帳號用補填的提示，其餘維持原樣。 */
export function mandatorContactRequiredNotice(mandatorEmail: string | null | undefined): string {
  return isReservedEmail(mandatorEmail) ? MANDATOR_CONTACT_PROXY_REQUIRED_NOTICE : MANDATOR_CONTACT_REQUIRED_NOTICE;
}

export const FEE_PAY_METHOD_LABELS: Record<ManagementFeePayMethod, string> = {
  cash: '現金繳付',
  deduct_from_rent: '於代為收取之租金內扣付',
  transfer: '轉帳繳付',
  other: '其他',
};

export const FEE_PERIOD_HINT = '1 個月是按月給付，多於 1 個月是按期給付。';

export const UNIT_FIELD_LABELS = {
  buildingNo: '專有部分建號',
  rightsScope: '權利範圍',
  encumbrance: '有無設定他項權利',
  encumbranceKinds: '他項權利的種類',
  seizure: '有無查封登記',
  range: '委託管理的範圍',
  rangeNote: '一部的範圍說明',
} as const;

export const UNIT_RANGE_LABELS = { whole: '租賃住宅全部', part: '租賃住宅一部' } as const;
export const UNIT_RANGE_NOTE_HINT = '寫出房間、面積與車位。';

export const RIGHTS_SCOPE_UNFILLED = '尚未帶入（物件沒有已核對的所有權部）';

export const ITEMS_HINT = {
  fixed: '固定七項，每份契約都有，不能取消。',
  optional: '選配七項，勾選的才列入契約。',
  derivedScope: '委託範圍由這裡的勾選推導：修繕與點交固定在，收取租金與管理押金依勾選。',
} as const;

export const DELIVERY_FIELD_LABELS = {
  dunningDays: '繳款期限屆滿後幾日內催收租金',
  deliveryDays: '代收租金或押金後幾日內交付',
  rentDeliveryNote: '收取租金的交付方式',
  depositDeliveryNote: '收取押金的交付方式',
} as const;

export const NOTICE_CONSENT_LABELS = {
  email: `${TERMS.mandator}與${TERMS.mandatary}同意以契約記載的電子郵件信箱作為書面通知`,
  platform: `${TERMS.mandator}與${TERMS.mandatary}同意以平台站內通知作為書面通知`,
  hint: '沒有勾選的項目，條文印「不同意」。兩項都不預先勾選。',
} as const;

/** 清單的來源與快照。原 `MANDATE_LIST_HINT` 的前兩句，原文不改；第三句（範圍依項目推導）畫面已看得出，刪除（#261）。 */
export const MANDATE_LIST_NOTE = `這份清單由${TERMS.mandator}的申請帶入，擬約時不能增加或減少租賃單位。名稱與地址是帶入當下的快照。`;
export const MANDATE_LIST_EMPTY = '清單沒有租賃單位。請回申請頁確認申請涵蓋的租賃單位。';

/** 審閱期的說明（MIL-242）。交付日由業者在草稿記錄，滿三個曆日才能線上送簽。記錄交付日的畫面屬畫面段。 */
export const REVIEW_PERIOD_NOTICE = `送簽前，要先記錄契約全文交付給${TERMS.mandator}的日期。交付滿三個曆日後才能線上送簽。`;

/** 選配項目的名稱，直接取自常數。固定七項在畫面直接用 MANAGEMENT_FIXED_ITEMS。 */
export const OPTIONAL_ITEM_NAMES = MANAGEMENT_OPTIONAL_ITEMS;
