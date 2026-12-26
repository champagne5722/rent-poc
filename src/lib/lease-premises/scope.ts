// 這份契約的租賃標的（哪一間，#1492）與租賃範圍（全部或一部，#1317），給契約本文以外的地方讀：附件二，與轉租後通知出租人的信。
// 條文自己讀 `premisesTerms`（lease-notice/premises-clause.ts）。只有純函式。
//
// 包租契約書 v6 與轉租契約書 v5 起讀租賃標的的 `premisesTerms`；更早的版本讀 `terms.scope` 與 `terms.scopeNote`，取值不變。
// 屋主讀轉租通知的資料庫函式有同一份取值規則：db/migrations/0525_owner_sublease_notice_no_doorplate.sql。兩處必須一起改，
// src/lib/sublease-owner-notice/owner-read-suite.ts 逐字比對。

import { usesAgreedTerms } from '../lease-notice/agreed-terms';
import { doorplateOf, partRangeText } from '../lease-notice/premises-clause';
import { BLANK } from '../official-forms';
import type { LeaseScope, MasterLeaseContractFields, SubleaseContractFields } from '../types';

export interface LeaseScopeText {
  /** 沒選時是 undefined。 */
  scope: LeaseScope | undefined;
  /** 一部時的位置說明：新版本是「第3層房間2間，面積20平方公尺」，更早的版本是使用者寫的文字。全部時不用。 */
  note: string | undefined;
}

export function leaseScopeOf(type: 'master_lease' | 'sublease', fields: MasterLeaseContractFields | SubleaseContractFields): LeaseScopeText {
  if (!usesAgreedTerms(type, fields)) return { scope: fields.terms?.scope, note: fields.terms?.scopeNote };
  const terms = fields.premisesTerms ?? {};
  return { scope: terms.scope, note: terms.scope === 'part' ? partRangeText(terms) : undefined };
}

/**
 * 租賃標的寫哪一間：有門牌是物件的地址；沒有門牌時是房屋稅籍編號，和契約本文、位置格局示意圖頁同一個判斷（doorplateOf，#1492）。
 * 更早的版本沒有「無門牌」可選，一律是地址欄，取值不變。
 */
export function premisesPlaceOf(type: 'master_lease' | 'sublease', fields: MasterLeaseContractFields | SubleaseContractFields): string {
  const door = usesAgreedTerms(type, fields) ? doorplateOf(fields) : undefined;
  return door?.noDoorplate ? `房屋稅籍編號：${door.houseTaxNo || BLANK}` : fields.propertyAddress;
}
