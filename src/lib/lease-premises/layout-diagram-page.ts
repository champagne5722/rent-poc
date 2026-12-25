// 契約書最後一頁的位置格局示意圖（#1337，公告第二點（二）1）：有沒有這一頁由契約欄位決定，不用讀圖。
// 只有純函式與常數，client 端也能引用。畫這一頁在 src/lib/pdf-layout-diagram.ts（伺服器端）。

import { usesLeaseNotice } from '../contract-clauses';
import { doorplateOf, partRangeText } from '../lease-notice/premises-clause';
import type { LeaseContractFields } from '../types';
import { hasLayoutDiagram } from './terms';

/** 這一頁的標題，也是公告第二點（二）1 條文引用的名稱。 */
export const LAYOUT_DIAGRAM_PAGE_TITLE = '租賃住宅位置格局示意圖';

/**
 * 產出 PDF 時要帶的圖。`jpeg` 是重新編碼過、核對過 SHA-256 的檔案內容。
 * 'measure' 只給算頁數、頁面地圖用：版面和有圖時相同，但不畫圖，所以不必讀檔。預覽、送簽與列印不得帶它。
 */
export type LayoutDiagramPrint = { jpeg: Uint8Array } | 'measure';

/**
 * 契約書要不要印位置格局示意圖頁：範本 v7 起（v6 以下不印）、出租一部分、而且有圖。
 * 選「全部」時不印，圖仍留在契約欄位（再改回「部分」時不必重傳）。
 */
export function layoutDiagramPageRequired(fields: LeaseContractFields): boolean {
  return usesLeaseNotice(fields) && fields.premisesTerms?.scope === 'part' && hasLayoutDiagram(fields);
}

/**
 * 標題下一行：門牌與租賃範圍。門牌的判斷和第二條相同（doorplateOf）：沒有門牌時印「房屋稅籍編號」與編號，不印物件的地址。
 * 沒填的值印底線。
 */
export function layoutDiagramCaption(fields: LeaseContractFields): string {
  const blank = '＿＿＿＿＿＿';
  const door = doorplateOf(fields);
  const where = door.noDoorplate ? `房屋稅籍編號：${door.houseTaxNo || blank}` : `門牌：${door.address || blank}`;
  return `${where}　租賃範圍：${partRangeText(fields.premisesTerms ?? {})}`;
}

/** 要印這一頁卻沒有圖可印。預覽、送簽與列印遇到時停止，不印出空白框。 */
export class LayoutDiagramMissingError extends Error {
  constructor() {
    super('這份契約要印位置格局示意圖，但沒有取得圖的內容');
    this.name = 'LayoutDiagramMissingError';
  }
}
