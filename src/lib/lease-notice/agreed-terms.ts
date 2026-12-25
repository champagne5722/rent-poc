// 哪些合約的租金支付、費用負擔與雙方約定事項由雙方選（#1336、#1335、#1316）。
//
// 這些項目存在合約欄位最上層的 `paymentTerms`（lease-payment-terms/）與 `leaseTerms`（terms.ts），沒有系統預設值。
// 更早的範本版本照舊：包租與轉租讀 `terms` 與 lease-family-terms.ts 的預設值，條文、檢查與存檔行為不變（ADR-0005）。
// 包租與轉租的條文、送簽前的缺漏與存草稿、包租附件二，以及三種合約的收款帳號缺列檢查，都用這一個判斷。
// 包租與轉租的租賃標的（lease-premises/）、當事人與管理人員的聯絡資料（lease-party-contact/）從同一個版本起適用，也用這一個判斷（#1317）。
// 住宅租賃的條文與缺漏用 contract-clauses.ts 的 usesLeaseNotice，兩者共用 LEASE_NOTICE_SINCE_VERSION。
// 只有純函式與常數，client 端也能引用。

import { LEASE_NOTICE_SINCE_VERSION } from '../clause-library';
import type { ContractType } from '../labels';
import type { TemplateBinding } from '../types';

/** 各合約類型從哪個範本版本起由雙方選。沒列的類型沒有這些欄位。 */
export const AGREED_TERMS_SINCE_VERSION: Readonly<Partial<Record<ContractType, number>>> = {
  lease: LEASE_NOTICE_SINCE_VERSION,
  master_lease: 6,
  sublease: 5,
};

/** 這份合約的租金支付、費用負擔與雙方約定事項是不是由雙方選。沒綁版本的早期草稿視為 v1。 */
export function usesAgreedTerms(type: ContractType, binding: TemplateBinding): boolean {
  const since = AGREED_TERMS_SINCE_VERSION[type];
  return since !== undefined && (binding.templateVersion ?? 1) >= since;
}
