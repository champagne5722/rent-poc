import type { ListTableData } from '@/components/reui/templates/list-table';

// 列表的顯示設定存在瀏覽器（#1392）：每張表的欄位顯示與排序。篩選、搜尋、勾選與分頁不存，和舊的列表（ListWorkspace）相同。
// 讀回時只收這張表現在有的欄位：欄位改名或拿掉後，舊的設定不會讓畫面壞掉。

const VERSION = 1;

export interface StoredTableView {
  columnVisibility: Record<string, boolean>;
  sorting: { id: string; desc: boolean }[] | undefined;
}

/** 要存的內容。states 是每張表目前的條件（data-table 的 ViewState）。 */
export function storedViewOf<S extends { columnVisibility: Record<string, boolean>; sorting: { id: string; desc: boolean }[] }>(states: Readonly<Record<string, S>>): string {
  const tables = Object.fromEntries(Object.entries(states).map(([id, s]) => [id, { columnVisibility: s.columnVisibility, sorting: s.sorting }]));
  return JSON.stringify({ v: VERSION, tables });
}

const isRecord = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** 讀回一張表的設定。沒有存過、格式不對或是別的版本時是 null。 */
export function restoreStoredView(table: Pick<ListTableData, 'id' | 'columns'>, raw: string | null): StoredTableView | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isRecord(parsed) || parsed.v !== VERSION || !isRecord(parsed.tables)) return null;
  const stored = parsed.tables[table.id];
  if (!isRecord(stored)) return null;
  const keys = new Set(table.columns.map((c) => c.key));
  const visibility = isRecord(stored.columnVisibility) ? stored.columnVisibility : {};
  const columnVisibility = Object.fromEntries(Object.entries(visibility).filter(([key, value]) => keys.has(key) && typeof value === 'boolean')) as Record<string, boolean>;
  const sorting = Array.isArray(stored.sorting)
    ? stored.sorting.filter((s): s is { id: string; desc: boolean } => isRecord(s) && typeof s.id === 'string' && keys.has(s.id) && typeof s.desc === 'boolean').map(({ id, desc }) => ({ id, desc }))
    : undefined;
  return { columnVisibility, sorting };
}
