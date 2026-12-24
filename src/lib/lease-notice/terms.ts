// 住宅租賃契約範本 v7 由租賃雙方選擇的項目（#1335）：標籤、選項與送簽前的缺漏。
//
// 公告第十點第三項、第十四點第一項、第二十點第三項與第二十一點，要租賃雙方在□裡選一項。
// 這些項目沒有預設值：沒有選過的，條文印空白的勾選框，不印成雙方已經約定（消費者保護法第 17 條第 3 項，
// 應記載事項未記載於契約者，仍構成契約之內容），送簽前列在「送簽前還差」。標籤同時是草稿頁欄位的名稱與缺漏的文字。
// 只有純函式與常數，client 端也能引用。

import { LEASE_ENFORCEMENT_ITEMS, LEASE_NOTICE_WAYS, type LeaseEnforcementItem, type LeaseNoticeTerms, type LeaseNoticeWay } from '../types';

/** 欄位與缺漏的名稱。 */
export const LEASE_NOTICE_TERM_LABELS = {
  restoreOnReturn: '室內裝修的返還方式',
  restoreOtherNote: '室內裝修返還方式的說明',
  earlyTermination: '得否任意終止租約',
  electronicNotice: '是否約定以電子方式通知',
  electronicNoticeWays: '電子通知的方式',
  notarization: '是否辦理公證',
  enforcement: '公證書是否載明逕受強制執行',
  enforcementItems: '逕受強制執行的事項',
} as const satisfies Record<keyof LeaseNoticeTerms, string>;

export const RESTORE_ON_RETURN_OPTIONS = [
  { value: 'restore', label: '負責回復原狀' },
  { value: 'as_is', label: '現況返還' },
  { value: 'other', label: '其他' },
] as const;

export const EARLY_TERMINATION_OPTIONS = [
  { value: 'allowed', label: '得任意終止' },
  { value: 'not_allowed', label: '不得任意終止' },
] as const;

export const ELECTRONIC_NOTICE_OPTIONS = [
  { value: 'agreed', label: '約定，郵寄以外另得以電子方式通知' },
  { value: 'not_agreed', label: '不約定，只以郵寄通知' },
] as const;

export const NOTICE_WAY_LABELS: Readonly<Record<LeaseNoticeWay, string>> = {
  email: '電子郵件信箱',
  sms: '手機簡訊',
  messaging: '即時通訊軟體',
};

export const NOTARIZATION_OPTIONS = [
  { value: 'agreed', label: '同意辦理公證' },
  { value: 'not_agreed', label: '不同意辦理公證' },
] as const;

export const ENFORCEMENT_OPTIONS = [
  { value: 'agreed', label: '同意' },
  { value: 'not_agreed', label: '不同意' },
] as const;

/** 逕受強制執行三款的簡稱（草稿頁的選項）。條文的全文在 shared.ts 的 enforcementItems。 */
export const ENFORCEMENT_ITEM_LABELS: Readonly<Record<LeaseEnforcementItem, string>> = {
  vacate: '一、承租人租期屆滿後不返還租賃住宅',
  arrears: '二、承租人欠繳的租金、費用與違約金',
  deposit: '三、出租人應返還的押金',
};

const nonEmpty = (v: string | undefined): boolean => typeof v === 'string' && v.trim() !== '';

/** 送簽前的缺漏：沒選的項目與選了之後還要補的內容。順序照公告的點次。 */
export function leaseNoticeTermIssues(terms: LeaseNoticeTerms | undefined): string[] {
  const t = terms ?? {};
  const L = LEASE_NOTICE_TERM_LABELS;
  const issues: string[] = [];
  if (!t.restoreOnReturn) issues.push(L.restoreOnReturn);
  else if (t.restoreOnReturn === 'other' && !nonEmpty(t.restoreOtherNote)) issues.push(L.restoreOtherNote);
  if (!t.earlyTermination) issues.push(L.earlyTermination);
  if (!t.electronicNotice) issues.push(L.electronicNotice);
  else if (t.electronicNotice === 'agreed' && (t.electronicNoticeWays ?? []).length === 0) issues.push(L.electronicNoticeWays);
  if (!t.notarization) issues.push(L.notarization);
  else if (t.notarization === 'agreed') {
    if (!t.enforcement) issues.push(L.enforcement);
    else if (t.enforcement === 'agreed' && (t.enforcementItems ?? []).length === 0) issues.push(L.enforcementItems);
  }
  return issues;
}

/** 「其他」說明的字數上限。 */
export const RESTORE_OTHER_NOTE_MAX = 200;

const CHOICES: Readonly<Record<Exclude<keyof LeaseNoticeTerms, 'restoreOtherNote' | 'electronicNoticeWays' | 'enforcementItems'>, readonly string[]>> = {
  restoreOnReturn: RESTORE_ON_RETURN_OPTIONS.map((o) => o.value),
  earlyTermination: EARLY_TERMINATION_OPTIONS.map((o) => o.value),
  electronicNotice: ELECTRONIC_NOTICE_OPTIONS.map((o) => o.value),
  notarization: NOTARIZATION_OPTIONS.map((o) => o.value),
  enforcement: ENFORCEMENT_OPTIONS.map((o) => o.value),
};
const LISTS: Readonly<Record<'electronicNoticeWays' | 'enforcementItems', readonly string[]>> = {
  electronicNoticeWays: LEASE_NOTICE_WAYS,
  enforcementItems: LEASE_ENFORCEMENT_ITEMS,
};

/**
 * 草稿存檔（PUT /api/contracts/[id]）時 `leaseTerms` 的形狀檢查。只看形狀與選項，選沒選完由送簽前的檢查擋。
 * 選項清空時是 null（草稿頁的下拉選單選回「請選擇」）。回 null 是沒問題。
 */
export function leaseNoticeTermsInputError(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return '雙方約定事項的格式有誤';
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (Object.hasOwn(CHOICES, key)) {
      if (typeof v !== 'string' || !CHOICES[key as keyof typeof CHOICES].includes(v)) return `${L_OF(key)}的選項有誤`;
    } else if (Object.hasOwn(LISTS, key)) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !LISTS[key as keyof typeof LISTS].includes(x))) return `${L_OF(key)}的選項有誤`;
    } else if (key === 'restoreOtherNote') {
      if (typeof v !== 'string' || v.length > RESTORE_OTHER_NOTE_MAX) return `${LEASE_NOTICE_TERM_LABELS.restoreOtherNote}最多 ${RESTORE_OTHER_NOTE_MAX} 字`;
    } else {
      return '雙方約定事項有不認得的欄位';
    }
  }
  return null;
}

const L_OF = (key: string): string => LEASE_NOTICE_TERM_LABELS[key as keyof typeof LEASE_NOTICE_TERM_LABELS] ?? key;
