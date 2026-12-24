// 附件二的型別（#862）。純型別。

import type { TemplateBinding } from '../types';

/** 明細表的一列，一列一戶（官方：請逐戶填載）。 */
export interface SubleaseConsentUnit {
  /** 租賃住宅標的的完整地址。 */
  address: string;
  /** 同意轉租全部或一部。還沒選是 null。 */
  scope: 'whole' | 'part' | null;
  /** 一部轉租時，轉租部分的位置說明。 */
  partLocation: string;
  /** 租賃起迄（YYYY-MM-DD）。 */
  startDate: string;
  endDate: string;
  /** 有無提前終止租約之約定。還沒選是 null。 */
  earlyTermination: boolean | null;
}

/**
 * 附件二的內容。形狀裡沒有租金、押金與聯絡資料，所以轉租時能整份交給次承租人（ADR-0112 決議 5）。
 * 不是合約，沒有合約類型。#855 第二步存進 `org.documents`。
 */
export interface SubleaseConsent extends TemplateBinding {
  lessorName: string;
  operatorName: string;
  /**
   * 包租契約書上印的立約日（YYYY-MM-DD），送簽時已確定。還沒填是 null。
   * 範本 v2 的線上簽署不印日期（`signingMethod` 是 online），這裡是 null。
   */
  masterLeaseContractDate: string | null;
  /**
   * 包租契約書的簽署方式（範本 v2 起，#1315）。online：本文與簽署欄寫「租賃雙方完成電子簽署之日」；
   * paper：印 `masterLeaseContractDate`。v1 沒有這個欄位，照舊印立約日。
   */
  signingMethod?: 'online' | 'paper';
  units: readonly SubleaseConsentUnit[];
  /** 附註：提前終止租約之事由。 */
  terminationReasons: string;
}
