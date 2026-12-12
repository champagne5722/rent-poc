import { KIND_LABEL } from '@/lib/mandate-requests/messages';
import { statusPresentation } from '@/lib/status-presentation';
import { MANDATE_REQUEST_KINDS, PROPERTY_TYPES, type PropertyGroup } from '@/lib/types';
import { LISTED_PROPERTY_STAGES, representativeUnit, selectPropertyGroups, type ListedPropertyStage } from './group-list';

// 物件列表新版（#778，shadcn/ui 加 ReUI 試做頁）的篩選、分組、排序與顯示設定。純函式，沒有 I/O。
// 篩選是標籤式的條件（欄位、條件、值），一條一個標籤，條件之間是「且」。關鍵字與封存仍沿用 group-list 的規則。
// 判斷階段一律用 stage，不用核對狀態（MIL-221）。

/** 篩選條件的一條。形狀和 ReUI Filters 的 FilterRule 相同，這裡只取用得到的欄位，不依賴元件。 */
export interface ListRule {
  path: string[];
  operator: string;
  value: unknown;
  negated?: boolean;
}

export type ListFieldId = 'stage' | 'source' | 'type' | 'keyword';
export type ListGroupBy = 'stage' | 'source' | 'none';
export type ListOrder = 'default' | 'name' | 'units' | 'rent';
export type ListProp = 'address' | 'anchor' | 'source' | 'units' | 'rent';
/** 三個快速檢視：全部、已成立、所有權已變更。 */
export type ListView = 'all' | ListedPropertyStage;

export interface ListDisplay {
  group: ListGroupBy;
  order: ListOrder;
  /** 在物件列底下列出租賃單位。 */
  units: boolean;
  showArchived: boolean;
  showEmptyGroups: boolean;
  props: ListProp[];
}

export const DEFAULT_LIST_DISPLAY: ListDisplay = {
  group: 'stage',
  order: 'default',
  units: true,
  showArchived: false,
  showEmptyGroups: false,
  props: ['address', 'anchor', 'source', 'units', 'rent'],
};

export const GROUP_LABEL: Record<ListGroupBy, string> = { stage: '狀態', source: '來源', none: '不分組' };
export const ORDER_LABEL: Record<ListOrder, string> = { default: '登錄順序', name: '名稱', units: '租賃單位數', rent: '租金' };
export const PROP_LABEL: Record<ListProp, string> = { address: '地址', anchor: '建號', source: '來源', units: '租賃單位數', rent: '租金' };

/** 自己登錄的物件沒有來源申請，分組與篩選時用這個值。 */
export const OWN_SOURCE = 'own';
export type SourceKey = typeof OWN_SOURCE | (typeof MANDATE_REQUEST_KINDS)[number];
export const SOURCE_KEYS: readonly SourceKey[] = [OWN_SOURCE, ...MANDATE_REQUEST_KINDS];

export function sourceKey(group: PropertyGroup): SourceKey {
  return group.source?.kind ?? OWN_SOURCE;
}

export function sourceLabel(key: SourceKey): string {
  return key === OWN_SOURCE ? '自己登錄' : `來自${KIND_LABEL[key]}`;
}

export function stageLabel(stage: ListedPropertyStage): string {
  return statusPresentation('propertyStage', stage).label;
}

export const VIEW_LABEL: Record<ListView, string> = {
  all: '全部',
  property: stageLabel('property'),
  ownership_changed: stageLabel('ownership_changed'),
};
export const LIST_VIEWS: readonly ListView[] = ['all', ...LISTED_PROPERTY_STAGES];

export { PROPERTY_TYPES };

const asStrings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : []);

/** 一條條件對一個物件。值是空的條件（還沒選完）不篩掉任何東西。 */
function matchRule(group: PropertyGroup, rule: ListRule): boolean {
  const field = rule.path[0] as ListFieldId | undefined;
  if (field === 'keyword') {
    const text = typeof rule.value === 'string' ? rule.value.trim() : '';
    if (!text) return true;
    const hit = selectPropertyGroups([group], { stage: 'all', keyword: text, showArchived: true }).length > 0;
    return rule.operator === 'not_contains' ? !hit : hit;
  }
  const values = asStrings(rule.value);
  if (values.length === 0) return true;
  const actual =
    field === 'stage' ? [group.stage] : field === 'source' ? [sourceKey(group)] : field === 'type' ? group.units.map((u) => u.type as string) : null;
  if (!actual) return true;
  const hit = actual.some((v) => values.includes(v));
  return (rule.operator === 'is_none_of') !== Boolean(rule.negated) ? !hit : hit;
}

/** 套用快速檢視、封存與每一條條件後的物件。回傳的組只帶可見的單位，順序依排序設定。 */
export function applyListView(groups: readonly PropertyGroup[], view: ListView, rules: readonly ListRule[], display: ListDisplay): PropertyGroup[] {
  const visible = selectPropertyGroups(groups, { stage: view, keyword: '', showArchived: display.showArchived });
  const matched = visible.filter((group) => rules.every((rule) => matchRule(group, rule)));
  return sortGroups(matched, display.order);
}

const rentOf = (group: PropertyGroup): number => Math.max(-1, ...group.units.map((u) => u.default_rent ?? -1));

export function sortGroups(groups: readonly PropertyGroup[], order: ListOrder): PropertyGroup[] {
  const rows = [...groups];
  if (order === 'name') rows.sort((a, b) => representativeUnit(a).name.localeCompare(representativeUnit(b).name, 'zh-Hant'));
  if (order === 'units') rows.sort((a, b) => b.units.length - a.units.length);
  if (order === 'rent') rows.sort((a, b) => rentOf(b) - rentOf(a));
  return rows;
}

export interface ListSection {
  key: string;
  label: string;
  rows: PropertyGroup[];
}

/** 依分組設定切成區段。不分組時只有一段。沒有資料的區段依設定決定要不要留。 */
export function sectionsOf(rows: readonly PropertyGroup[], display: ListDisplay): ListSection[] {
  if (display.group === 'none') return [{ key: 'all', label: '全部', rows: [...rows] }];
  const sections: ListSection[] =
    display.group === 'stage'
      ? LISTED_PROPERTY_STAGES.map((stage) => ({ key: stage, label: stageLabel(stage), rows: rows.filter((g) => g.stage === stage) }))
      : SOURCE_KEYS.map((key) => ({ key, label: sourceLabel(key), rows: rows.filter((g) => sourceKey(g) === key) }));
  return display.showEmptyGroups ? sections : sections.filter((s) => s.rows.length > 0);
}

/** 快速檢視各自的物件數（受封存設定影響，不受條件影響），標在檢視的按鈕上。 */
export function viewCounts(groups: readonly PropertyGroup[], showArchived: boolean): Record<ListView, number> {
  const visible = selectPropertyGroups(groups, { stage: 'all', keyword: '', showArchived });
  return {
    all: visible.length,
    property: visible.filter((g) => g.stage === 'property').length,
    ownership_changed: visible.filter((g) => g.stage === 'ownership_changed').length,
  };
}

/** 物件的租金摘要：單位的預設租金取最低到最高。都沒填時是 null。 */
export function rentSummary(group: PropertyGroup): string | null {
  const rents = group.units.map((u) => u.default_rent).filter((r): r is number => r != null);
  if (rents.length === 0) return null;
  const fmt = (n: number) => `$${n.toLocaleString('en-US')}`;
  const min = Math.min(...rents);
  const max = Math.max(...rents);
  return min === max ? fmt(min) : `${fmt(min)}–${fmt(max)}`;
}

/** 從 localStorage 讀回的顯示設定。欄位缺少或值不認得時用預設值，舊版存的設定不會讓畫面壞掉。 */
export function parseListDisplay(raw: string | null): ListDisplay {
  if (!raw) return DEFAULT_LIST_DISPLAY;
  try {
    const saved = JSON.parse(raw) as Partial<ListDisplay>;
    const pick = <T extends string>(value: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(value as T) ? (value as T) : fallback);
    const bool = (value: unknown, fallback: boolean) => (typeof value === 'boolean' ? value : fallback);
    return {
      group: pick(saved.group, Object.keys(GROUP_LABEL) as ListGroupBy[], DEFAULT_LIST_DISPLAY.group),
      order: pick(saved.order, Object.keys(ORDER_LABEL) as ListOrder[], DEFAULT_LIST_DISPLAY.order),
      units: bool(saved.units, DEFAULT_LIST_DISPLAY.units),
      showArchived: bool(saved.showArchived, DEFAULT_LIST_DISPLAY.showArchived),
      showEmptyGroups: bool(saved.showEmptyGroups, DEFAULT_LIST_DISPLAY.showEmptyGroups),
      props: Array.isArray(saved.props) ? saved.props.filter((p): p is ListProp => p in PROP_LABEL) : DEFAULT_LIST_DISPLAY.props,
    };
  } catch {
    return DEFAULT_LIST_DISPLAY;
  }
}
