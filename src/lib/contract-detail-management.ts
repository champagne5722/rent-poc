// 合約詳情頁的委託管理合約摘要（MIL-212 畫面段甲，驗收條件 7）：委託人、受託人、委託期間、報酬約定與委託標的。
// 純函式，沒有 I/O。每列是標籤加幾行文字，畫面用同一個元件顯示。
// 租賃類合約的物件與地址不適用委託管理合約，委託管理合約的標的在委託標的清單。

import { signerRoleTitle } from './labels';
import { feeText, termText } from './management-clauses';
import { mandateScopeText, type MandateItem } from './mandate-schedule';
import type { ManagementContractFields } from './types';

export interface ContractSummaryRow {
  key: string;
  label: string;
  lines: string[];
}

/** 沒有租賃單位時的文字。申請涵蓋的單位都會帶入清單，空清單代表資料不完整。 */
export const NO_MANDATE_ITEMS_TEXT = '清單沒有租賃單位';

/** 委託標的每列一行：名稱、地址與委託範圍。 */
export function mandateItemLines(items: readonly MandateItem[]): string[] {
  if (items.length === 0) return [NO_MANDATE_ITEMS_TEXT];
  return items.map((item) => `${item.propertyName}（${item.propertyAddress}）：${mandateScopeText(item.scopes)}`);
}

/** 詳情頁屬性卡裡，委託管理合約取代「物件、地址、出租人、承租人」的幾列。 */
export function managementSummaryRows(fields: ManagementContractFields, items: readonly MandateItem[]): ContractSummaryRow[] {
  return [
    { key: 'mandator', label: signerRoleTitle('party_a', 'management'), lines: [`${fields.mandatorName}（${fields.mandatorEmail}）`] },
    { key: 'mandatary', label: signerRoleTitle('party_b', 'management'), lines: [`${fields.mandataryName}（${fields.mandataryEmail}）`] },
    { key: 'term', label: '委託期間', lines: [termText(fields)] },
    { key: 'fee', label: '報酬約定', lines: [feeText(fields)] },
    { key: 'mandate', label: '委託標的', lines: mandateItemLines(items) },
  ];
}
