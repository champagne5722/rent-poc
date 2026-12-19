import {
  NO_GROUPING,
  type FilterFieldDef,
  type Grouping,
  type ListConfig,
  type ListRule,
  type ListSectionOut,
  type ListViewResult,
  type OrderDef,
  type ViewState,
} from './types';
import { dateRangeOf, periodOverlaps } from './date-range';

// 共用列表元件的純函式（#849）：設定加檢視狀態，得到分組後的列。沒有 I/O，也不碰 React。
// 篩選條件之間是「且」。值是空的條件（還沒選完）與指到不存在欄位的條件不篩掉任何列（和 ReUI Filters 的「條件未完成」一致）。

/** 分組設定裡沒有的值，收進這一段，避免列消失。 */
export const OTHER_GROUP_KEY = '__other';
const OTHER_GROUP_LABEL = '其他';

/** 設定的預設檢視狀態：第一個分組、第一個排序、預設開啟的欄位、不顯示封存。 */
export function defaultViewState<Row>(config: ListConfig<Row>): ViewState {
  return {
    groupBy: config.groupings[0]?.id ?? NO_GROUPING,
    orderBy: config.orders[0]?.id ?? '',
    direction: 'asc',
    filters: [],
    columns: config.columns.filter((c) => c.defaultOn).map((c) => c.id),
    showEmptyGroups: false,
    showArchived: false,
  };
}

/** 預設檢視的完整狀態：預設值加上它覆蓋的項目。不認得的 id 退回第一個預設檢視。 */
export function presetState<Row>(config: ListConfig<Row>, presetId: string): ViewState {
  const preset = config.presets.find((p) => p.id === presetId) ?? config.presets[0];
  return { ...defaultViewState(config), ...preset?.state };
}

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

function matchRule<Row>(row: Row, rule: ListRule, fields: readonly FilterFieldDef<Row>[]): boolean {
  const field = fields.find((f) => f.id === rule.path[0]);
  if (!field) return true;
  if (field.kind === 'date-range') {
    // 條件未完成（只填一個日期、迄日早於起日）不篩掉任何列
    const range = dateRangeOf(rule.value);
    if (range.state !== 'ready') return true;
    return periodOverlaps(field.periodOf(row), range.from, range.to);
  }
  let hit: boolean;
  let negative: boolean;
  if (field.kind === 'text') {
    const needle = typeof rule.value === 'string' ? rule.value.trim().toLowerCase() : '';
    if (!needle) return true;
    hit = field.textOf(row).toLowerCase().includes(needle);
    negative = rule.operator === 'not_contains';
  } else {
    const wanted = asStrings(rule.value);
    if (wanted.length === 0) return true;
    hit = field.valuesOf(row).some((v) => wanted.includes(v));
    negative = rule.operator === 'is_none_of';
    // 只有「是」的欄位：畫面的「反轉條件」不能把它變成「不是」，否則沒有這項資料的列會混進結果
    if (field.isOnly) return hit;
  }
  return (negative !== Boolean(rule.negated)) ? !hit : hit;
}

function compareBy<Row>(order: OrderDef<Row> | undefined, direction: ViewState['direction']) {
  const sign = direction === 'desc' ? -1 : 1;
  return (a: Row, b: Row) => (order ? sign * order.compare(a, b) : 0);
}

function sectionsOf<Row>(grouping: Grouping<Row>, rows: Row[], showEmpty: boolean): ListSectionOut<Row>[] {
  const known = new Set(grouping.groups.map((g) => g.key));
  const collapsed = new Set(grouping.collapsedByDefault ?? []);
  const sections: ListSectionOut<Row>[] = grouping.groups.map((g) => ({
    key: g.key,
    label: g.label,
    icon: g.icon,
    rows: rows.filter((r) => grouping.keyOf(r) === g.key),
    collapsedByDefault: collapsed.has(g.key),
  }));
  const strays = rows.filter((r) => !known.has(grouping.keyOf(r)));
  if (strays.length > 0) sections.push({ key: OTHER_GROUP_KEY, label: OTHER_GROUP_LABEL, rows: strays, collapsedByDefault: false });
  return showEmpty ? sections : sections.filter((s) => s.rows.length > 0);
}

/**
 * 設定、列與檢視狀態 → 分組後的列。
 * 順序：先處理封存（得到 total），再套篩選（得到 shown 與 hidden），再排序，最後分組。
 * 不改動傳入的列與狀態；不認得的 groupBy、orderBy 退回設定的第一個。
 */
export function buildListView<Row>(config: ListConfig<Row>, rows: readonly Row[], state: ViewState): ListViewResult<Row> {
  const archivable = config.isArchived;
  const visible = archivable && !state.showArchived ? rows.filter((r) => !archivable(r)) : [...rows];
  const matched = visible.filter((r) => state.filters.every((rule) => matchRule(r, rule, config.filters)));
  const order = config.orders.find((o) => o.id === state.orderBy) ?? config.orders[0];
  const sorted = matched.sort(compareBy(order, state.direction));

  const grouping = state.groupBy === NO_GROUPING ? undefined : (config.groupings.find((g) => g.id === state.groupBy) ?? config.groupings[0]);
  const sections: ListSectionOut<Row>[] = grouping
    ? sectionsOf(grouping, sorted, state.showEmptyGroups)
    : sorted.length > 0
      ? [{ key: 'all', label: '全部', rows: sorted, collapsedByDefault: false }]
      : [];
  return { sections, shown: sorted.length, total: visible.length, hidden: visible.length - sorted.length };
}

/** 每個預設檢視各自通過的列數，標在檢視分頁上。封存與顯示欄位沿用目前的設定，條件用該檢視自己的。 */
export function presetCounts<Row>(config: ListConfig<Row>, rows: readonly Row[], current: ViewState): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const preset of config.presets) {
    const state = { ...presetState(config, preset.id), showArchived: current.showArchived };
    counts[preset.id] = buildListView(config, rows, state).shown;
  }
  return counts;
}

/** 檢視狀態裡存在瀏覽器的部分：顯示面板的設定。篩選與預設檢視由頁面決定，不存。 */
export type StoredDisplay = Pick<ViewState, 'groupBy' | 'orderBy' | 'direction' | 'columns' | 'showEmptyGroups' | 'showArchived'>;

export function storedDisplay(state: ViewState): StoredDisplay {
  const { groupBy, orderBy, direction, columns, showEmptyGroups, showArchived } = state;
  return { groupBy, orderBy, direction, columns, showEmptyGroups, showArchived };
}

/**
 * 從瀏覽器讀回的顯示設定。欄位缺少或值不認得時用 fallback，舊版存的設定不會讓畫面壞掉。
 * filters 一律用 fallback：條件不存瀏覽器。
 */
export function parseViewState<Row>(config: ListConfig<Row>, raw: string | null, fallback: ViewState): ViewState {
  if (!raw) return fallback;
  let saved: Partial<Record<keyof ViewState, unknown>>;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return fallback;
    saved = parsed as typeof saved;
  } catch {
    return fallback;
  }
  const groupIds = [NO_GROUPING, ...config.groupings.map((g) => g.id)];
  const columnIds = config.columns.map((c) => c.id);
  const savedColumns = asStrings(saved.columns).filter((id) => columnIds.includes(id));
  return {
    ...fallback,
    groupBy: typeof saved.groupBy === 'string' && groupIds.includes(saved.groupBy) ? saved.groupBy : fallback.groupBy,
    orderBy: typeof saved.orderBy === 'string' && config.orders.some((o) => o.id === saved.orderBy) ? saved.orderBy : fallback.orderBy,
    direction: saved.direction === 'asc' || saved.direction === 'desc' ? saved.direction : fallback.direction,
    columns: Array.isArray(saved.columns) ? columnIds.filter((id) => savedColumns.includes(id)) : fallback.columns,
    showEmptyGroups: typeof saved.showEmptyGroups === 'boolean' ? saved.showEmptyGroups : fallback.showEmptyGroups,
    showArchived: typeof saved.showArchived === 'boolean' ? saved.showArchived : fallback.showArchived,
  };
}
