// 附件一第 11 項（管理委員會與管理費）的金額帶到第六條（#1336 接 #1338）。
//
// 兩處講的是同一筆錢：業者在附件一填大樓收的月繳金額，費用負擔那一段選承租人負擔時，第六條的金額先用附件一的，業者能改。
// 規則只在這個檔案：第六條的條文（lease-notice/payment-clauses.ts）與送簽前檢查（contract-types/lease.ts）都先經過 paymentTermsWithAnnexFees。
// 「第六條」是住宅租賃與轉租的條次，包租是第五條。包租與轉租的條文在 lease-family-agreed-clauses.ts，檢查在 contract-types/lease-family.ts（#1316）。
// 不另存一份：業者在第六條填了金額就用業者填的；清掉之後回到附件一的金額；附件一改了而第六條沒填，第六條跟著改。
// 只有純函式，client 端也能引用（畫面預填第六條的欄位用 annexFeeAmounts）。

import type { ConditionAnnex } from '../master-lease-annex/types';
import type { PremisesMark } from '../premises-mark';
import type { LeasePaymentTerms } from '../types';
import { PAYMENT_AMOUNT_MAX } from './terms';

export interface AnnexFeeAmounts {
  managementFeeMonthly?: number;
  parkingFeeMonthly?: number;
}

/** 附件一填的是文字：拿掉逗號、空白與「元」之後是 0 以上的整數才算金額，其他不帶。 */
function amountOf(text: string | undefined): number | undefined {
  const digits = (text ?? '').replace(/[,，\s]/g, '').replace(/元$/, '');
  if (!/^\d+$/.test(digits)) return undefined;
  const amount = Number(digits);
  return amount <= PAYMENT_AMOUNT_MAX ? amount : undefined;
}

/**
 * 附件一第 11 項能帶到第六條的月繳金額。有管理委員會、該列選「月繳」才有；季繳、年繳與其他不換算。
 * 沒有附件一、沒有管理委員會或金額不是整數時回空物件。
 */
export function annexFeeAmounts(annex: ConditionAnnex | undefined): AnnexFeeAmounts {
  if (annex?.choices.committee !== 'yes') return {};
  const out: AnnexFeeAmounts = {};
  if (annex.choices.managementFee === 'monthly') out.managementFeeMonthly = amountOf(annex.values.managementFeeMonthly);
  // 附件一第 3 項選「無停車位」：沒有停車位管理費可帶
  if (annex.choices.parkingFee === 'monthly' && annex.choices.parking !== 'no') out.parkingFeeMonthly = amountOf(annex.values.parkingFeeMonthly);
  return Object.fromEntries(Object.entries(out).filter(([, v]) => v !== undefined)) as AnnexFeeAmounts;
}

/**
 * 第六條的費用約定，沒自己填的金額用附件一的。管理費由承租人負擔時才帶（金額只印在「由承租人負擔」之下）。
 * 沒有第六條的資料（`undefined`）時不憑空生出資料。不改傳進來的物件。
 * `premises`（#1317）：包租契約書 v6 與轉租契約書 v5 帶登記標示，有沒有車位只看 `hasParking`，和租賃標的那一條相同，不看附件一第 3 項。
 * 住宅租賃契約不帶，照舊看附件一（改看登記標示屬 #1492）。
 */
export function paymentTermsWithAnnexFees(terms: LeasePaymentTerms | undefined, annex: ConditionAnnex | undefined, premises?: Pick<PremisesMark, 'hasParking'>): LeasePaymentTerms | undefined {
  if (!terms) return terms;
  // 沒有車位時，第六條不印停車位管理費：第六條自己存的金額也不用。沒有附件一或 parking 沒選時維持現狀
  const noParking = premises ? premises.hasParking === false : annex?.choices.parking === 'no';
  const t: LeasePaymentTerms = noParking ? { ...terms, parkingFeeMonthly: null } : terms;
  if (t.managementFee !== 'party_b') return t;
  const carried = annexFeeAmounts(annex);
  if (noParking) delete carried.parkingFeeMonthly;
  return {
    ...t,
    ...(t.managementFeeMonthly == null && carried.managementFeeMonthly !== undefined ? { managementFeeMonthly: carried.managementFeeMonthly } : {}),
    ...(t.parkingFeeMonthly == null && carried.parkingFeeMonthly !== undefined ? { parkingFeeMonthly: carried.parkingFeeMonthly } : {}),
  };
}
