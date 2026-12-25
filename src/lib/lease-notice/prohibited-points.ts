// 其他約定事項的提醒（#1492）：業者在「其他約定事項」寫了文字時，送簽前檢查列出公告不得記載（包租是不得約定）的項目。
//
// 只提醒，不擋下，也不用關鍵字判斷寫了什麼：寫了不得記載的內容，後果是那一條無效（消費者保護法第 17 條第 4 項、租賃住宅市場發展及管理條例第 5 條第 5 項）；
// 關鍵字判斷會擋錯，也會讓業者以為沒被擋就是合法。
// 三份公告的項目不同，各用自己的清單：住宅租賃與轉租各十項，包租七項。清單和條文放在一起，由條文的反向測試守住。
// 只對由雙方約定的範本版本生效（usesAgreedTerms），更早的版本沒有這則提醒。只有純函式。

import type { ContractType } from '../labels';
import type { NoticePoint } from '../lease-family-clauses';
import { MASTER_LEASE_PROHIBITED_POINTS } from '../master-lease-clauses';
import { SUBLEASE_PROHIBITED_POINTS } from '../sublease-clauses';
import type { ContractFields } from '../types';
import { usesAgreedTerms } from './agreed-terms';
import { LEASE_PROHIBITED_POINTS } from './clauses';

const POINTS: Readonly<Partial<Record<ContractType, readonly NoticePoint[]>>> = {
  lease: LEASE_PROHIBITED_POINTS,
  master_lease: MASTER_LEASE_PROHIBITED_POINTS,
  sublease: SUBLEASE_PROHIBITED_POINTS,
};

/** 送簽前檢查的提醒：公告不得記載的項目。`items` 照公告的點次，畫面逐項列出。 */
export interface ExtraTermsNotice {
  code: 'extra_terms_prohibited_points';
  message: string;
  items: string[];
}

export function extraTermsNotice(type: ContractType, fields: ContractFields): ExtraTermsNotice | null {
  const points = POINTS[type];
  if (!points || !usesAgreedTerms(type, fields) || !(fields as { extra?: string }).extra?.trim()) return null;
  return {
    code: 'extra_terms_prohibited_points',
    message: '「其他約定事項」有填寫內容。內政部公告規定下列各項不得寫進契約，寫了那一項約定無效，送簽前請逐項確認。',
    items: points.map((p) => p.title),
  };
}
