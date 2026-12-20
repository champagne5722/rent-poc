import type { ReactNode } from 'react';

// 共用列表元件 ListWorkspace 的設定與檢視狀態（#849，規格 docs/ui/list-spec.md，#840）。
// 第一版只做系統預設檢視與存在瀏覽器的顯示設定：不做看板（layouts），也不做個人存檢視（SavedView）。
// 這個檔只有型別，沒有 I/O，也不依賴 UI 元件庫。

/** 篩選條件的一條。形狀是 ReUI Filters 的 FilterRule 去掉 id 與 type，不依賴元件。 */
export interface ListRule {
  /** 第一項是篩選欄位的 id。 */
  path: string[];
  operator: string;
  value: unknown;
  negated?: boolean;
}

export type SortDirection = 'asc' | 'desc';

/** 使用者看到的檢視狀態：預設值加上預設檢視與顯示面板的調整。 */
export interface ViewState {
  /** Grouping.id 或 NO_GROUPING。 */
  groupBy: string;
  orderBy: string;
  direction: SortDirection;
  filters: ListRule[];
  /** 顯示的欄位 id，順序依 ListConfig.columns。 */
  columns: string[];
  showEmptyGroups: boolean;
  /** 只有設了 isArchived 的列表才有作用。 */
  showArchived: boolean;
}

/** 「不分組」的 id。每張列表都有，不必列在 groupings。 */
export const NO_GROUPING = 'none';

export interface GroupDef {
  key: string;
  label: string;
  icon?: ReactNode;
}

export interface Grouping<Row> {
  id: string;
  /** 顯示面板的選項名稱。 */
  label: string;
  keyOf: (row: Row) => string;
  /** 固定順序；狀態類的分組順序是產品定義。 */
  groups: GroupDef[];
  collapsedByDefault?: string[];
}

export interface FilterOptionDef {
  value: string;
  label: string;
  icon?: ReactNode;
}

interface FilterFieldBase {
  id: string;
  label: string;
  icon?: ReactNode;
}

export interface SelectFilterField<Row> extends FilterFieldBase {
  kind: 'select';
  options: FilterOptionDef[];
  /** 一列在這個欄位的值；一列可以有多個值（例如物件底下多個租賃單位的型態）。 */
  valuesOf: (row: Row) => string[];
  /** 只提供「是」一個運算子，不提供「不是」。反向條件會讓沒有這項資料的列混進結果（例如別組織主辦、沒有文件資料的案件）。 */
  isOnly?: boolean;
}

export interface TextFilterField<Row> extends FilterFieldBase {
  kind: 'text';
  /** 一列可被搜尋的文字（例如名稱、地址、建號）。 */
  textOf: (row: Row) => string;
}

/**
 * 日期區間：條件值是 [起日, 迄日]，都是台北日期字串（YYYY-MM-DD），不轉時區。
 * 一列有自己的一段期間；期間與條件的區間有重疊（含邊界日）就留下。
 */
export interface DateRangeFilterField<Row> extends FilterFieldBase {
  kind: 'date-range';
  /** 一列的期間。start 是空的列沒有期間，不列入；end 是空的視為持續到無限遠。 */
  periodOf: (row: Row) => { start: string | null; end: string | null };
}

export type FilterFieldDef<Row> = SelectFilterField<Row> | TextFilterField<Row> | DateRangeFilterField<Row>;

/** 欄位的儲存格能對列做的事。 */
export interface CellContext {
  /** 開這一列的右側摘要，並把 hint 交給摘要（例如「只看招租中」）。沒有設摘要的列表不會用到。 */
  openPeek: (hint?: string) => void;
}

export interface ColumnDef<Row> {
  id: string;
  /** 顯示面板的選項名稱。 */
  label: string;
  /** 預設是否顯示。 */
  defaultOn: boolean;
  render: (row: Row, cell: CellContext) => ReactNode;
  /** 儲存格裡有按鈕或連結時設 true。整列的點擊區（開摘要的按鈕或換頁的連結）改成蓋在列底下，儲存格的內容浮在上面，避免互動元素裡面再放互動元素。這欄也不截斷，按鈕不會被裁掉。 */
  interactive?: boolean;
  /** 窄螢幕是否隱藏（只影響元件的排版，不影響純函式）。 */
  hideBelow?: 'sm' | 'md' | 'lg' | 'xl';
  /** 欄寬 class，例如 'w-32'；沒給就依內容。 */
  widthClass?: string;
  align?: 'start' | 'end';
}

export interface OrderDef<Row> {
  id: string;
  label: string;
  /** 升冪的比較函式；direction 為 desc 時整個反過來。 */
  compare: (a: Row, b: Row) => number;
}

export interface Preset {
  id: string;
  /** 檢視分頁名稱，例如「進行中」。 */
  label: string;
  /** 它覆蓋預設的哪幾項。 */
  state: Partial<ViewState>;
}

export interface RowAction {
  id: string;
  label: string;
  onSelect: () => void;
  danger?: boolean;
}

export interface ListConfig<Row> {
  /** 'properties'、'contracts'、'cases'…；存瀏覽器設定的鍵用它。 */
  key: string;
  rowId: (row: Row) => string;
  /** 取 NAV_LABEL，和選單同名。 */
  title: string;
  /** 可分組的欄位；第一個是預設。 */
  groupings: Grouping<Row>[];
  filters: FilterFieldDef<Row>[];
  columns: ColumnDef<Row>[];
  /** 可排序的欄位；第一個是預設。 */
  orders: OrderDef<Row>[];
  /** 系統預設檢視；第一個是預設。 */
  presets: Preset[];
  /** 該列是否已封存。沒設就沒有封存概念。 */
  isArchived?: (row: Row) => boolean;
  /** 列的主要文字（名稱）。 */
  primary: (row: Row) => ReactNode;
  /** 列的純文字名稱，用在列上按鈕的可存取名稱（例如「更多操作：XX 物件」），讓每一列的按鈕可以區分。 */
  rowName: (row: Row) => string;
  /** 列首的小圖示（例如狀態圖示）。 */
  leading?: (row: Row, groupBy: string) => ReactNode;
  /**
   * 點一列時做什麼。有 peek 就開右側摘要，沒有就進詳情；兩者至少一個。有 peek 沒有 href 時，摘要沒有「開啟完整頁」；href 回傳 null 的列（還沒有詳情頁的資產）也沒有。
   * direct 回傳網址的列，點一下就直接換頁、不開摘要；回傳 null 的列照 peek 開摘要。給「一次點擊就要到詳情」的列表用（#874）。
   */
  open: { peek: (row: Row, hint?: string) => ReactNode; href?: (row: Row) => string | null; direct?: (row: Row) => string | null } | { peek?: undefined; href: (row: Row) => string };
  /** 分組與排序是產品定義、使用者不能改的列表（例如我的待辦）。設了就沒有顯示面板，也不讀瀏覽器存的設定。 */
  fixedView?: boolean;
  /** 列上操作。最多一個直接顯示，其餘收進選單。 */
  rowActions?: (row: Row) => RowAction[];
  /** 設了就把 rowActions 全部收進一個選單，沒有直接顯示的按鈕（例如資產列的「發起流動」）。label 是選單的名稱。 */
  rowMenu?: { label: string };
  create?: { label: string; href: string; allowed: boolean };
  empty: { reason: string; action?: { label: string; href: string } };
}

/** 分組後的一段。 */
export interface ListSectionOut<Row> {
  key: string;
  label: string;
  icon?: ReactNode;
  rows: Row[];
  /** 載入時是否摺疊。 */
  collapsedByDefault: boolean;
}

export interface ListViewResult<Row> {
  sections: ListSectionOut<Row>[];
  /** 通過篩選、分組後的列數。 */
  shown: number;
  /** 套用篩選前、已處理封存設定的列數。 */
  total: number;
  /** total 減 shown：被篩選隱藏的列數。 */
  hidden: number;
}
