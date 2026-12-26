// 測試用的租金支付、費用與稅費（#1336）：每一項都選好，送簽前不缺。帳號是假的。

import type { LeasePaymentTerms } from '../types';

export const FILLED_LEASE_PAYMENT_TERMS: LeasePaymentTerms = {
  rentPayment: 'cash',
  managementFee: 'party_a',
  waterFee: 'party_b',
  electricityFee: 'party_b',
  electricityBilling: 'per_kwh',
  gasFee: 'party_b',
  internetFee: 'party_b',
};

/** 測試用的假帳號。 */
export const FAKE_ACCOUNT = '0001-2345-6789';

/** 包租契約書 v6 用的：公告的電費沒有計費方式（#1316）。轉租契約書 v5 用 FILLED_LEASE_PAYMENT_TERMS。 */
export const FILLED_MASTER_LEASE_PAYMENT_TERMS: LeasePaymentTerms = {
  rentPayment: 'cash',
  managementFee: 'party_a',
  waterFee: 'party_b',
  electricityFee: 'party_b',
  gasFee: 'party_b',
  internetFee: 'party_b',
};
