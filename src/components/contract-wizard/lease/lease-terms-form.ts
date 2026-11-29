// 建約精靈第 ② 步，包租與轉租合約的 `terms` 表單值轉換（MIL-211 畫面段甲）。純函式。
// 只編輯兩組：租賃範圍（`scope`、`scopeNote`）與次承租人通訊地址（`partyB.mailingAddress`）。
// `LeaseFamilyTerms` 其餘欄位原樣保留，沿用 `lease-family-terms.ts` 的預設值，不在這個畫面編輯。

import type { ContractType } from '@/lib/labels';
import type { LeaseFamilyTerms } from '@/lib/types';

/** 第 ② 步表單裡 `terms` 的值。欄位名稱用 ['terms', ...] 的巢狀路徑。 */
export interface LeaseTermsFormValues {
  scope?: 'whole' | 'part';
  scopeNote?: string;
  partyB?: { mailingAddress?: string };
}

/** 包租與轉租合約有租賃範圍，轉租合約另有次承租人通訊地址。租賃合約沒有這兩組。 */
export const hasLeaseScope = (contractType: ContractType): boolean => contractType === 'master_lease' || contractType === 'sublease';
export const hasSubleaseAddress = (contractType: ContractType): boolean => contractType === 'sublease';

/** 載入草稿時填進表單的值。範圍沒填時顯示預設的「全部」。 */
export function leaseTermsFormValuesOf(terms: LeaseFamilyTerms | undefined): LeaseTermsFormValues {
  return {
    scope: terms?.scope ?? 'whole',
    scopeNote: terms?.scopeNote ?? '',
    partyB: { mailingAddress: terms?.partyB?.mailingAddress ?? '' },
  };
}

/**
 * 把表單值併回 `terms`。租賃合約原樣回傳。
 * 範圍是全部時不留說明。通訊地址去掉前後空白，空字串不留鍵，必填檢查靠「沒有這個鍵」判斷缺漏。
 */
export function mergeLeaseTerms(base: LeaseFamilyTerms | undefined, values: LeaseTermsFormValues | undefined, contractType: ContractType): LeaseFamilyTerms | undefined {
  if (!hasLeaseScope(contractType) || !values) return base;
  const next: LeaseFamilyTerms = { ...base };
  const scope = values.scope ?? next.scope ?? 'whole';
  next.scope = scope;
  const note = (values.scopeNote ?? '').trim();
  if (scope === 'part' && note) next.scopeNote = note;
  else delete next.scopeNote;
  if (hasSubleaseAddress(contractType)) {
    const address = (values.partyB?.mailingAddress ?? '').trim();
    const partyB = { ...next.partyB };
    if (address) partyB.mailingAddress = address;
    else delete partyB.mailingAddress;
    if (Object.keys(partyB).length > 0) next.partyB = partyB;
    else delete next.partyB;
  }
  return next;
}
