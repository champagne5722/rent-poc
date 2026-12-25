import type { ListRowData } from '@/components/reui/patterns/ListRow';

// 列表版型的資料表（#1222）：資料的形狀，與搜尋、篩選、排序、分頁、選取的規則。都是純函式。現行的畫面在 blocks/tasks/data-table.tsx。
// 搜尋、兩個值的先後、第二順序（matchesSearch、compareValues、secondSort）也給舊展示頁的 ListTable.tsx 用，規則只有這一份。
// 頁面只傳資料：欄位寫名稱與種類（kind），對齊、寬度與格式由版型依種類決定，不收節點與樣式。
//
// 選取的規則（選用變體，預設關閉）：選取的永遠是目前條件下找得到的列。
//   換頁、排序、改每頁筆數：保留。
//   搜尋、篩選：看不到的列從選取拿掉，清除條件後不會自己回來。
//   切換情境（分頁）：清空。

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
  /** 預設不顯示，使用者從「顯示欄位」選單打開。只有應用組合的 ReUI 版（blocks/tasks 的資料表）看這一項。 */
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
  /** 搜尋或篩選沒有結果時，多寫一句「有 N（單位）被隱藏」。沒有寫就不顯示。只有 blocks/tasks 的資料表看這一項。 */
  hiddenUnit?: string;
  sort?: ListSort;
  /** 主要排序的值相同時的第二順序，不隨主要排序的方向改變（#1222）。沒有寫的表，值相同的列維持資料原本的順序。 */
  thenBy?: ListSort;
}

export interface ListQuery {
  search: string;
  facets: Readonly<Record<string, readonly string[]>>;
  sort?: ListSort;
  page: number;
  pageSize: number;
}

export const PAGE_SIZES = [10, 20, 50] as const;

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

const matchesFacet = (row: ListTableRow, key: string, picked: readonly string[] | undefined) => !picked?.length || picked.includes(cellText(row.values[key]));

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

function compare(column: ListColumn, a: ListTableRow, b: ListTableRow, direction: ListSort['direction']): number {
  const [x, y] = [a.values[column.key], b.values[column.key]];
  // 沒有值的列兩個方向都在最後
  if (x === undefined || y === undefined) return x === y ? 0 : x === undefined ? 1 : -1;
  const by = compareValues(column, x, y);
  return direction === 'asc' ? by : -by;
}

export interface ListResult {
  /** 符合條件並排序後的全部列，不只這一頁。 */
  rows: readonly ListTableRow[];
  pageRows: readonly ListTableRow[];
  total: number;
  from: number;
  to: number;
  page: number;
  pageCount: number;
  /** 每個篩選的每個選項有幾筆：套用搜尋與其他篩選，不套用自己。 */
  counts: Readonly<Record<string, Readonly<Record<string, number>>>>;
}

export function runQuery(table: ListTableData, query: ListQuery): ListResult {
  const found = table.rows.filter((row) => matchesSearch(table, row, query.search));
  const passes = (row: ListTableRow, except?: string) => table.facets.every((f) => f.key === except || matchesFacet(row, f.key, query.facets[f.key]));
  const rows = found.filter((row) => passes(row));
  const { sort } = query;
  const column = sort && table.columns.find((c) => c.key === sort.key);
  const then = secondSort(table, sort?.key);
  const second = then && table.columns.find((c) => c.key === then.key);
  if (sort && column) rows.sort((a, b) => compare(column, a, b, sort.direction) || (then && second ? compare(second, a, b, then.direction) : 0));
  const counts = Object.fromEntries(
    table.facets.map((facet) => {
      const others = found.filter((row) => passes(row, facet.key)).map((row) => cellText(row.values[facet.key]));
      return [facet.key, Object.fromEntries(facet.options.map((option) => [option, others.filter((text) => text === option).length]))];
    }),
  );
  const total = rows.length;
  const pageCount = Math.max(1, Math.ceil(total / query.pageSize));
  const page = Math.min(Math.max(1, query.page), pageCount);
  const start = (page - 1) * query.pageSize;
  const pageRows = rows.slice(start, start + query.pageSize);
  return { rows, pageRows, total, from: total === 0 ? 0 : start + 1, to: start + pageRows.length, page, pageCount, counts };
}

export const hasConditions = (query: ListQuery): boolean => query.search.trim() !== '' || Object.values(query.facets).some((picked) => picked.length > 0);

export interface ListState {
  tableId: string;
  /** 每張資料表各自的條件。 */
  queries: Readonly<Record<string, ListQuery>>;
  selected: readonly string[];
}

export type ListAction =
  | { type: 'table'; id: string }
  | { type: 'query'; patch: Partial<ListQuery> }
  | { type: 'sort'; key: string }
  | { type: 'clear' }
  | { type: 'select-row'; id: string }
  | { type: 'select-page'; checked: boolean }
  | { type: 'select-none' };

const initialQuery = (table: ListTableData): ListQuery => ({ search: '', facets: {}, sort: table.sort, page: 1, pageSize: PAGE_SIZES[0] });

/** 這張資料表目前的條件。資料換成另一張表時，還沒有條件的用預設。 */
export const queryOf = (state: ListState, table: ListTableData): ListQuery => state.queries[table.id] ?? initialQuery(table);

export function initialListState(tables: readonly ListTableData[]): ListState {
  return {
    tableId: tables[0]?.id ?? '',
    queries: Object.fromEntries(tables.map((t): [string, ListQuery] => [t.id, initialQuery(t)])),
    selected: [],
  };
}

export function listReducer(tables: readonly ListTableData[], state: ListState, action: ListAction): ListState {
  const table = tables.find((t) => t.id === state.tableId);
  if (!table) return state;
  const query = queryOf(state, table);
  /** 換條件：只換頁時停在那一頁，其他條件改變回到第 1 頁；看不到的列從選取拿掉。 */
  const withQuery = (patch: Partial<ListQuery>): ListState => {
    const next: ListQuery = { ...query, page: 1, ...patch };
    const visible = new Set(runQuery(table, next).rows.map((row) => row.id));
    return { ...state, queries: { ...state.queries, [table.id]: next }, selected: state.selected.filter((id) => visible.has(id)) };
  };
  switch (action.type) {
    case 'table':
      return tables.some((t) => t.id === action.id) && action.id !== state.tableId ? { ...state, tableId: action.id, selected: [] } : state;
    case 'query':
      return withQuery(action.patch);
    case 'sort':
      return withQuery({ sort: { key: action.key, direction: query.sort?.key === action.key && query.sort.direction === 'asc' ? 'desc' : 'asc' } });
    case 'clear':
      return withQuery({ search: '', facets: {} });
    case 'select-row':
      return { ...state, selected: state.selected.includes(action.id) ? state.selected.filter((id) => id !== action.id) : [...state.selected, action.id] };
    case 'select-page': {
      const page = runQuery(table, query).pageRows.map((row) => row.id);
      const rest = state.selected.filter((id) => !page.includes(id));
      return { ...state, selected: action.checked ? [...rest, ...page] : rest };
    }
    case 'select-none':
      return { ...state, selected: [] };
  }
}

/** 整頁勾選框的樣子：全部勾、都沒勾、只勾了一部分。 */
export function pageSelection(selected: readonly string[], pageRows: readonly ListTableRow[]): boolean | 'indeterminate' {
  const count = pageRows.filter((row) => selected.includes(row.id)).length;
  if (count === 0) return false;
  return count === pageRows.length ? true : 'indeterminate';
}
