import type { ListRowData } from '@/components/reui/patterns/ListRow';

// 列表的資料表（#1222）：資料的形狀，與搜尋、排序的規則。都是純函式。畫面、篩選、分頁與勾選在 blocks/tasks/data-table.tsx。
// 頁面只傳資料：欄位寫名稱與種類（kind），對齊、寬度與格式由資料表依種類決定，不收節點與樣式。

export type ListColumnKind = 'title' | 'text' | 'status' | 'days' | 'amount' | 'date';
export type ListStatus = NonNullable<ListRowData['status']>;
/** title、text、date（YYYY-MM-DD）是字串，days、amount 是數字，status 是狀態標籤。沒有值不寫。 */
export type ListCellValue = string | number | ListStatus | undefined;

export interface ListColumn {
  key: string;
  label: string;
  kind: ListColumnKind;
  /**
   * 排序順序，寫格子的字（狀態欄寫狀態名稱）。一項寫成陣列時，陣列裡的字排在同一個位置（例如「等前提生效」和它底層的步驟）。
   * 不在順序裡的字排在所有已知的字後面。
   */
  order?: readonly (string | readonly string[])[];
  /** 天數欄：從幾天起用警示色。 */
  warnFrom?: number;
  /** 預設不顯示，使用者從「顯示欄位」選單打開。 */
  hidden?: boolean;
}

export interface ListTableRow {
  id: string;
  /** 詳情頁網址。 */
  href: string;
  values: Readonly<Record<string, ListCellValue>>;
}

export interface ListFacet {
  /** 篩選哪一欄。 */
  key: string;
  label: string;
  options: readonly string[];
}

export interface ListSort {
  key: string;
  direction: 'asc' | 'desc';
}

/** 一張資料表。有兩張以上時，每張是一個分頁。 */
export interface ListTableData {
  id: string;
  label: string;
  columns: readonly ListColumn[];
  rows: readonly ListTableRow[];
  facets: readonly ListFacet[];
  search: { /** 給報讀器的完整名稱，開頭是看得見的標籤「搜尋」。 */ label: string; placeholder: string; keys: readonly string[] };
  /** 本來就沒有資料：寫原因與接下來做什麼。 */
  emptyText: string;
  /** 搜尋或篩選沒有結果。 */
  noMatchText: string;
  /** 搜尋或篩選沒有結果時，多寫一句「有 N（單位）被隱藏」。沒有寫就不顯示。 */
  hiddenUnit?: string;
  sort?: ListSort;
  /** 主要排序的值相同時的第二順序，不隨主要排序的方向改變（#1222）。沒有寫的表，值相同的列維持資料原本的順序。 */
  thenBy?: ListSort;
}

/** 這一格的字：狀態取名稱。 */
export function cellText(value: ListCellValue): string {
  if (value === undefined) return '';
  return typeof value === 'object' ? value.label : String(value);
}

export const titleOf = (table: Pick<ListTableData, 'columns'>, row: ListTableRow): string => cellText(row.values[table.columns.find((c) => c.kind === 'title')?.key ?? '']);

export const formatAmount = (value: number): string => `${value.toLocaleString('en-US')} 元`;

const normalize = (text: string) => text.normalize('NFKC').toLowerCase().replace(/\s+/g, '');

/** 搜尋：每個詞都要出現在搜尋欄位裡，不分全形半形、大小寫與空白。 */
export function matchesSearch(table: Pick<ListTableData, 'search'>, row: ListTableRow, search: string): boolean {
  const words = search.split(/\s+/).map(normalize).filter(Boolean);
  const haystack = table.search.keys.map((key) => normalize(cellText(row.values[key]))).join('\n');
  return words.every((word) => haystack.includes(word));
}

/** 這個字在指定順序裡的位置。不在順序裡時排在最後（不是 -1，否則會排到所有已知的字前面）。 */
function rankOf(order: NonNullable<ListColumn['order']>, text: string): number {
  const at = order.findIndex((entry) => (typeof entry === 'string' ? entry === text : entry.includes(text)));
  return at === -1 ? order.length : at;
}

/** 兩個有值的格子的先後（由小到大）：數字相減、狀態照指定的順序、其他照中文排序。 */
export function compareValues(column: ListColumn, x: ListCellValue, y: ListCellValue): number {
  if (typeof x === 'number' && typeof y === 'number') return x - y;
  if (column.order) return rankOf(column.order, cellText(x)) - rankOf(column.order, cellText(y));
  return cellText(x).localeCompare(cellText(y), 'zh-Hant', { numeric: true });
}

/** 主要排序之後接著的第二順序。沒有寫，或主要排序就是那一欄時沒有。 */
export const secondSort = (table: Pick<ListTableData, 'thenBy'>, sortKey: string | undefined): ListSort | undefined => (table.thenBy?.key === sortKey ? undefined : table.thenBy);
