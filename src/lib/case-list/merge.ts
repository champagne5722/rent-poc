import { demoCaseRows, orgOfAccount } from '../demo-seed/mock-data/case-list-rows';
import type { AccountEmail } from '../demo-seed/mock-data/codes';
import type { SpecDate } from '../demo-seed/mock-data/dates';
import type { CaseListRow } from './row';

// 新版案件列表：資料庫的案件加上資料庫還沒有的示範案件（#911）。
// 示範資料第二批（送簽之後、進行中、已結案）還沒寫進資料庫，所以那幾件案件暫時由示範資料補上，列上標 `source: 'demo'`。
// 同一件案件資料庫有就用資料庫：示範資料的狀態可能在後面（例如示範是進行中、資料庫目前是草稿），以資料庫為準。

const keyOf = (r: CaseListRow) => `${r.kind}|${r.host}|${r.property}`;

/**
 * 資料庫的列在前，示範的列接在後面。同業務、同主辦、同物件的列一對一相消：資料庫有一列，就拿掉示範的一列。
 * 兩邊的物件寫法要一致：資料庫的標題在 `assetTitleOf` 整理過，示範的 `property` 是物件地址。
 */
export function mergeDemoRows(real: readonly CaseListRow[], demo: readonly CaseListRow[]): { rows: CaseListRow[]; demoCount: number } {
  const remaining = new Map<string, CaseListRow[]>();
  for (const d of demo) remaining.set(keyOf(d), [...(remaining.get(keyOf(d)) ?? []), d]);
  for (const r of real) remaining.get(keyOf(r))?.shift();
  const extra = demo.filter((d) => remaining.get(keyOf(d))?.includes(d));
  return { rows: [...real, ...extra], demoCount: extra.length };
}

/** 登入者的 email 是示範帳號時，回示範資料裡他看得到的案件；不是示範帳號回空陣列。日期平移到 today（台北日期）。 */
export function demoRowsForEmail(email: string | null, today: SpecDate): CaseListRow[] {
  if (!email || orgOfAccount(email as AccountEmail) === null) return [];
  return demoCaseRows(email as AccountEmail, today).map((r) => ({ ...r, source: 'demo' as const }));
}
