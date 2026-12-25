// 由租賃雙方選擇的項目（#1335）：標籤、選項、送簽前的缺漏與存草稿的形狀檢查。
// 住宅租賃契約 v7、包租契約書 v6 與轉租契約書 v5（#1316）用同一份，三份公告的差異寫在 NoticeTermsProfile。
//
// 公告第十點第三項、第十四點第一項、第二十點第三項與第二十一點，要租賃雙方在□裡選一項。
// 這些項目沒有預設值：沒有選過的，條文印空白的勾選框，不印成雙方已經約定（消費者保護法第 17 條第 3 項，
// 應記載事項未記載於契約者，仍構成契約之內容），送簽前列在「送簽前還差」。標籤同時是草稿頁欄位的名稱與缺漏的文字。
// 只有純函式與常數，client 端也能引用。

import type { ContractType } from '../labels';
import { LEASE_ENFORCEMENT_ITEMS, LEASE_FEE_PAYERS, LEASE_NOTICE_WAYS, type LeaseEnforcementItem, type LeaseNoticeTerms, type LeaseNoticeWay } from '../types';

/** 欄位與缺漏的名稱（住宅租賃）。前四項只有包租有。 */
export const LEASE_NOTICE_TERM_LABELS = {
  otherUse: '是否同意以其他方式供他人居住',
  renovation: '是否同意室內裝修',
  renovationCostPayer: '室內裝修費用的負擔',
  renovationCostOtherNote: '室內裝修費用負擔的說明',
  restoreOnReturn: '室內裝修的返還方式',
  restoreOtherNote: '室內裝修返還方式的說明',
  earlyTermination: '得否任意終止租約',
  electronicNotice: '是否約定以電子方式通知',
  electronicNoticeWays: '電子通知的方式',
  notarization: '是否辦理公證',
  enforcement: '公證書是否載明逕受強制執行',
  enforcementItems: '逕受強制執行的事項',
} as const satisfies Record<keyof LeaseNoticeTerms, string>;

type NoticeTermLabels = Readonly<Record<keyof LeaseNoticeTerms, string>>;

/** 三份公告不同的地方。條文的稱謂與措辭不在這裡。 */
export interface NoticeTermsProfile {
  labels: NoticeTermLabels;
  /**
   * 包租公告第七點第二項與第九點：出租人選同意或不同意供他人居住、同意或不同意室內裝修。
   * 同意室內裝修時才問費用與返還方式；沒有這兩項的公告，返還方式一律要選。
   */
  lessorConsents: boolean;
}

export const LEASE_NOTICE_TERMS_PROFILE: NoticeTermsProfile = { labels: LEASE_NOTICE_TERM_LABELS, lessorConsents: false };

/** 包租公告第十三點、轉租公告第十四點寫「於期限屆滿前……得／不得……終止租約」，不是住宅租賃的「任意終止」。 */
const FAMILY_LABELS: NoticeTermLabels = { ...LEASE_NOTICE_TERM_LABELS, earlyTermination: '期限屆滿前得否終止租約' };

export const MASTER_LEASE_NOTICE_TERMS_PROFILE: NoticeTermsProfile = { labels: FAMILY_LABELS, lessorConsents: true };
export const SUBLEASE_NOTICE_TERMS_PROFILE: NoticeTermsProfile = { labels: FAMILY_LABELS, lessorConsents: false };

const PROFILES: Readonly<Partial<Record<ContractType, NoticeTermsProfile>>> = {
  lease: LEASE_NOTICE_TERMS_PROFILE,
  master_lease: MASTER_LEASE_NOTICE_TERMS_PROFILE,
  sublease: SUBLEASE_NOTICE_TERMS_PROFILE,
};

/** 這種合約用哪一份公告的差異。只看類型，不看範本版本（版本的門檻是 agreed-terms.ts 的 usesAgreedTerms）。 */
export function noticeTermsProfileOf(type: ContractType): NoticeTermsProfile | null {
  return PROFILES[type] ?? null;
}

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
export function leaseNoticeTermIssues(terms: LeaseNoticeTerms | undefined, profile: NoticeTermsProfile = LEASE_NOTICE_TERMS_PROFILE): string[] {
  const t = terms ?? {};
  const L = profile.labels;
  const issues: string[] = [];
  if (profile.lessorConsents) {
    if (!t.otherUse) issues.push(L.otherUse);
    if (!t.renovation) issues.push(L.renovation);
    else if (t.renovation === 'allowed') {
      if (!t.renovationCostPayer) issues.push(L.renovationCostPayer);
      else if (t.renovationCostPayer === 'other' && !nonEmpty(t.renovationCostOtherNote)) issues.push(L.renovationCostOtherNote);
    }
  }
  // 包租不同意室內裝修（或還沒選）時，沒有返還方式可以約定
  if (!profile.lessorConsents || t.renovation === 'allowed') {
    if (!t.restoreOnReturn) issues.push(L.restoreOnReturn);
    else if (t.restoreOnReturn === 'other' && !nonEmpty(t.restoreOtherNote)) issues.push(L.restoreOtherNote);
  }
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

const NOTE_KEYS = ['restoreOtherNote', 'renovationCostOtherNote'] as const;
type NoteKey = (typeof NOTE_KEYS)[number];
/** 只有包租收的鍵。 */
const LESSOR_CONSENT_KEYS: readonly string[] = ['otherUse', 'renovation', 'renovationCostPayer', 'renovationCostOtherNote'] satisfies (keyof LeaseNoticeTerms)[];

const CHOICES: Readonly<Record<Exclude<keyof LeaseNoticeTerms, NoteKey | 'electronicNoticeWays' | 'enforcementItems'>, readonly string[]>> = {
  otherUse: ['allowed', 'not_allowed'],
  renovation: ['allowed', 'not_allowed'],
  renovationCostPayer: LEASE_FEE_PAYERS,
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

const UNKNOWN_KEY_ERROR = '雙方約定事項有不認得的欄位';

/**
 * 草稿存檔（PUT /api/contracts/[id]）時 `leaseTerms` 的形狀檢查。只看形狀與選項，選沒選完由送簽前的檢查擋。
 * 選項清空時是 null（草稿頁的下拉選單選回「請選擇」）。回 null 是沒問題。
 */
export function leaseNoticeTermsInputError(value: unknown, profile: NoticeTermsProfile = LEASE_NOTICE_TERMS_PROFILE): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return '雙方約定事項的格式有誤';
  const labelOf = (key: string): string => profile.labels[key as keyof LeaseNoticeTerms];
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (!profile.lessorConsents && LESSOR_CONSENT_KEYS.includes(key)) return UNKNOWN_KEY_ERROR;
    if (Object.hasOwn(CHOICES, key)) {
      if (typeof v !== 'string' || !CHOICES[key as keyof typeof CHOICES].includes(v)) return `${labelOf(key)}的選項有誤`;
    } else if (Object.hasOwn(LISTS, key)) {
      if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !LISTS[key as keyof typeof LISTS].includes(x))) return `${labelOf(key)}的選項有誤`;
    } else if ((NOTE_KEYS as readonly string[]).includes(key)) {
      if (typeof v !== 'string' || v.length > RESTORE_OTHER_NOTE_MAX) return `${labelOf(key)}最多 ${RESTORE_OTHER_NOTE_MAX} 字`;
    } else {
      return UNKNOWN_KEY_ERROR;
    }
  }
  return null;
}
