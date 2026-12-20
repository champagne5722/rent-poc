'use client';

import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronRight, ListFilter, Maximize2, MoreHorizontal, Plus, SlidersHorizontal, X } from 'lucide-react';
import { DateRangeEditor } from './DateRangeEditor';
import { dateRangeText } from '@/lib/list-workspace/date-range';
import { Filters, createFilterQuery, flattenFilterRules, type FilterField, type FilterQuery } from '@/components/reui/filters/filters';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Button } from '@/components/reui/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/ui/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/reui/ui/popover';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/ui/select';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from '@/components/reui/ui/sheet';
import { Switch } from '@/components/reui/ui/switch';
import { Tabs, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import { buildListView, parseViewState, presetCounts, presetState, storedDisplay } from '@/lib/list-workspace/view';
import { NO_GROUPING, type ColumnDef, type ListConfig, type ListRule, type ViewState } from '@/lib/list-workspace/types';
import { cn } from '@/lib/utils';

// 共用列表元件「列表工作區」（#849，規格 docs/ui/list-spec.md）。每張列表只提供 ListConfig，操作手感全部相同：
// - 頁首：標題，建立動作在右側（至多一顆 primary）。
// - 檢視分頁：系統預設檢視（ListConfig.presets），標筆數。
// - 工具列：篩選標籤（ReUI Filters）與顯示面板（分組、排序、欄位、空分組、已封存）。
// - 內容：分組標題（36px 以上，可摺疊，捲動時黏在捲動區頂端）、列（44px 以上，整列可點）。
// - 點一列：設了 peek 就開右側摘要，列表保持可見；沒設就進詳情。設了 direct 的列，有目的地時一次點擊就換頁（#874）。
// 第一版不做看板與個人存檢視（規格檔首的「主控定案」）。顯示設定存在瀏覽器；篩選條件不存。
// 元件只用 ReUI 與 shadcn/ui（src/components/reui），不匯入 antd。資料由頁面載入後傳進來。
// 列上操作預設第一個直接顯示、其餘收進選單；config.rowMenu 設了就全部收進一個選單（資產列的「發起流動」）。
// 列上的危險操作（撤回、封存）必須二次確認：確認由各列表在 RowAction.onSelect 裡自己做（本元件不知道該問什麼）。

export interface ListWorkspaceProps<Row> {
  config: ListConfig<Row>;
  rows: readonly Row[];
  /** 載入時選哪個預設檢視；沒給用第一個。 */
  initialPresetId?: string;
  /** 頁首標題右側的內容，例如資料狀況的說明。建立動作仍由 config.create 決定。 */
  headerExtra?: ReactNode;
}

const FILTER_LABELS = {
  addFilter: '篩選', searchFields: '搜尋欄位…', searchOperators: '搜尋條件…', searchOptions: '搜尋…', clearAll: '清除全部', clear: '清除', apply: '套用', discard: '取消',
  back: '上一步', empty: '沒有結果', remove: '移除', duplicate: '複製', negate: '反轉條件', filtersLabel: '篩選', valuePlaceholder: '輸入文字…', selectPlaceholder: '選擇…',
  noValue: '未選', selectCondition: '選擇條件', incomplete: '條件未完成', fieldsLabel: '欄位', itemCount: (n: number) => `${n} 項`, resultsAnnouncement: (n: number) => `${n} 個結果`,
  where: '條件', and: '且', or: '或',
  // 標籤上看得到或報讀得到的字（ReUI 預設是英文，例如「2 selected」）
  valueCount: (n: number) => `${n} 項`, valueDetail: (summary: string, values: string[]) => `${summary}：${values.join('、')}`,
  chipMenu: (field: string) => `${field}的篩選選項`, combinator: '切換且或', combinatorLabel: (word: string) => `${word}，切換且或`,
  countAnnouncement: (n: number) => `已套用 ${n} 個篩選條件`, negated: (op: string) => `不${op}`, readOnly: '唯讀，這些篩選條件不能改。',
};
const OPERATOR_LABELS = { is_any_of: '是', is_none_of: '不是', contains: '包含', not_contains: '不包含' };
const SELECT_OPERATORS = [
  { value: 'is_any_of', label: '是', arity: 'many' as const, inverse: 'is_none_of' },
  { value: 'is_none_of', label: '不是', arity: 'many' as const, inverse: 'is_any_of' },
];
// 只有「是」：運算子選單不提供「不是」，標籤選單也不顯示「反轉條件」（filters-chip.tsx 的 canNegate）。buildListView 對 isOnly 欄位仍忽略反轉，擋住舊的或手寫的條件
const IS_ONLY_OPERATORS = [{ value: 'is_any_of', label: '是', arity: 'many' as const }];
// 日期區間：只有「重疊」一個運算子，值是 [起日, 迄日]（#954）
const DATE_RANGE_OPERATORS = [{ value: 'overlaps', label: '重疊', arity: 'range' as const }];
const TEXT_OPERATORS = [
  { value: 'contains', label: '包含', inverse: 'not_contains' },
  { value: 'not_contains', label: '不包含', inverse: 'contains' },
];

// Tailwind 只認字面上的 class，所以窄螢幕隱藏的對照寫成固定字串。
const HIDE_BELOW: Record<NonNullable<ColumnDef<unknown>['hideBelow']>, string> = {
  sm: 'hidden sm:flex',
  md: 'hidden md:flex',
  lg: 'hidden lg:flex',
  xl: 'hidden xl:flex',
};

const displayKey = (listKey: string) => `rent-poc:list:${listKey}:display`;

function rulesOf(query: FilterQuery): ListRule[] {
  return flattenFilterRules(query).map((r) => ({ path: r.path, operator: r.operator, value: r.value, negated: r.negated }));
}

function queryOf(rules: readonly ListRule[]): FilterQuery {
  return createFilterQuery(rules.map((r, i) => ({ id: `rule-${i}`, type: 'rule' as const, path: r.path, operator: r.operator, value: r.value, negated: r.negated })));
}

export default function ListWorkspace<Row>({ config, rows, initialPresetId, headerExtra }: ListWorkspaceProps<Row>) {
  const firstPreset = initialPresetId ?? config.presets[0]?.id ?? '';
  const [presetId, setPresetId] = useState(firstPreset);
  const [state, setState] = useState<ViewState>(() => presetState(config, firstPreset));
  const [query, setQuery] = useState<FilterQuery>(() => queryOf(presetState(config, firstPreset).filters));
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [selected, setSelected] = useState<string | null>(null);
  // 從儲存格開摘要時帶的提示（例如只看招租中）。nonce 讓同一個提示再點一次也會重設摘要
  const [peekHint, setPeekHint] = useState<{ hint: string | undefined; nonce: number }>({ hint: undefined, nonce: 0 });
  const openRow = (id: string, hint?: string) => {
    setSelected(id);
    setPeekHint((h) => ({ hint, nonce: h.nonce + 1 }));
  };
  const regionId = useId();

  // 顯示設定存在瀏覽器。server 端沒有 localStorage，載入後才讀，避免 hydration 不一致
  useEffect(() => {
    if (config.fixedView) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 只在掛載時讀一次瀏覽器的設定
    setState((s) => parseViewState(config, localStorage.getItem(displayKey(config.key)), s));
  }, [config]);

  const patchDisplay = (patch: Partial<ViewState>) =>
    setState((s) => {
      const next = { ...s, ...patch };
      localStorage.setItem(displayKey(config.key), JSON.stringify(storedDisplay(next)));
      return next;
    });
  const changePreset = (id: string) => {
    const next = presetState(config, id);
    setPresetId(id);
    setState((s) => ({ ...next, columns: s.columns, showEmptyGroups: s.showEmptyGroups, showArchived: s.showArchived }));
    setQuery(queryOf(next.filters));
    setCollapsed(new Set());
  };
  const changeQuery = (q: FilterQuery) => {
    setQuery(q);
    setState((s) => ({ ...s, filters: rulesOf(q) }));
  };
  const clearFilters = () => changeQuery(createFilterQuery());

  const result = useMemo(() => buildListView(config, rows, state), [config, rows, state]);
  const counts = useMemo(() => presetCounts(config, rows, state), [config, rows, state]);
  const archivedCount = useMemo(() => (config.isArchived ? rows.filter(config.isArchived).length : 0), [config, rows]);
  const columns = config.columns.filter((c) => state.columns.includes(c.id));
  const hasFilters = state.filters.length > 0;
  const selectedRow = selected === null ? null : (rows.find((r) => config.rowId(r) === selected) ?? null);
  const fullPageHref = selectedRow !== null && config.open.href ? config.open.href(selectedRow) : null;

  const fields: FilterField[] = config.filters.map((f) =>
    f.kind === 'date-range'
      ? {
          id: f.id, label: f.label, icon: f.icon, type: 'range', operators: DATE_RANGE_OPERATORS, defaultOperator: 'overlaps',
          editor: DateRangeEditor, valueText: ({ value }) => dateRangeText(value),
        }
      : f.kind === 'select'
      ? {
          id: f.id, label: f.label, icon: f.icon, type: 'select', operators: f.isOnly ? IS_ONLY_OPERATORS : SELECT_OPERATORS, defaultOperator: 'is_any_of',
          options: f.options.map((o) => ({ value: o.value, label: o.label, icon: o.icon })),
        }
      : { id: f.id, label: f.label, icon: f.icon, type: 'text', operators: TEXT_OPERATORS, defaultOperator: 'contains' },
  );

  const isCollapsed = (key: string, byDefault: boolean) => (collapsed.has(key) ? !byDefault : byDefault);
  const toggleSection = (key: string) =>
    setCollapsed((c) => {
      const next = new Set(c);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });

  const hasToolbar = config.presets.length > 1 || config.filters.length > 0 || !config.fixedView;

  return (
    // frame-fill：後台外框看到這個類別就拿掉工作區的留白與自己的頂部列，列表填滿卡片（AppShell.module.css）
    <ReuiRoot className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      {/* 頁首：標題與建立動作。標題和選單名稱相同 */}
      <header className="flex h-12 shrink-0 items-center gap-3 border-b px-6">
        <h1 className="shrink-0 text-sm font-medium">{config.title}</h1>
        {headerExtra}
        {config.create?.allowed && (
          <Button asChild size="sm" className="ml-auto">
            <Link href={config.create.href}>
              <Plus />
              {config.create.label}
            </Link>
          </Button>
        )}
      </header>

      {/* 工具列：左邊檢視分頁，右邊篩選與顯示面板。三者都沒有的列表不畫這一列 */}
      {hasToolbar && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-6 py-2">
          {config.presets.length > 1 && (
            <Tabs value={presetId} onValueChange={changePreset}>
              <TabsList aria-label="檢視">
                {config.presets.map((p) => (
                  // 檢視分頁沒有各自的 TabsContent，切換的是下方同一個清單區；Radix 預設的 aria-controls 指向不存在的元素
                  <TabsTrigger key={p.id} value={p.id} className="px-3" aria-controls={regionId}>
                    {p.label}
                    <span className="text-muted-foreground tabular-nums">{counts[p.id] ?? 0}</span>
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
          )}
          <div className="ml-auto flex items-center gap-1.5">
            <span role="status" className="mr-1 text-xs text-muted-foreground tabular-nums">
              {result.shown} / {result.total}
            </span>
            {/* 沒有條件時篩選按鈕在工具列；有條件後改由下方的標籤列承接，避免同一組條件出現兩次 */}
            {!hasFilters && config.filters.length > 0 && (
              <Filters
                fields={fields}
                query={query}
                onQueryChange={changeQuery}
                labels={FILTER_LABELS}
                operatorLabels={OPERATOR_LABELS}
                size="sm"
                trigger={
                  <Button variant="ghost" size="icon-sm" aria-label="新增篩選條件">
                    <ListFilter />
                  </Button>
                }
              />
            )}
            {!config.fixedView && <DisplayMenu config={config} state={state} onChange={patchDisplay} archivedCount={archivedCount} />}
          </div>
        </div>
      )}

      {/* 篩選標籤列：有條件時才出現，每一條一個標籤 */}
      {hasFilters && (
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-6 py-2">
          <Filters
            fields={fields}
            query={query}
            onQueryChange={changeQuery}
            labels={FILTER_LABELS}
            operatorLabels={OPERATOR_LABELS}
            size="sm"
            showClear
            trigger={
              <Button variant="ghost" size="icon-sm" aria-label="再加一個篩選條件">
                <Plus />
              </Button>
            }
          />
        </div>
      )}

      {/* 卡片內唯一的捲動區（docs/ui/linear-parity.md） */}
      <div id={regionId} data-scroll-region="workspace" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] [scrollbar-width:thin]">
        {rows.length === 0 ? (
          <EmptyState empty={config.empty} />
        ) : result.shown === 0 ? (
          <div className="flex flex-col items-center gap-3 px-6 py-20 text-sm">
            <p className="text-muted-foreground">沒有符合條件的項目</p>
            <div className="flex items-center gap-4 rounded-lg border px-4 py-2.5">
              <span>
                <span className="tabular-nums">{result.hidden}</span> <span className="text-muted-foreground">個被篩選隱藏</span>
              </span>
              <Button variant="ghost" size="sm" onClick={clearFilters}>
                清除篩選
                <X />
              </Button>
            </div>
          </div>
        ) : (
          result.sections.map((section) => (
            <Collapsible key={section.key} open={!isCollapsed(section.key, section.collapsedByDefault)} onOpenChange={() => toggleSection(section.key)}>
              {state.groupBy !== NO_GROUPING && (
                <CollapsibleTrigger className="group/g sticky top-0 z-10 flex min-h-9 w-full items-center gap-2 border-b bg-muted px-6 text-left text-sm hover:bg-muted/80">
                  <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]/g:rotate-90" aria-hidden />
                  {section.icon}
                  <span className="font-medium">{section.label}</span>
                  <span className="text-muted-foreground tabular-nums">{section.rows.length}</span>
                </CollapsibleTrigger>
              )}
              <CollapsibleContent>
                {section.rows.map((row) => (
                  <ListRow key={config.rowId(row)} config={config} row={row} columns={columns} groupBy={state.groupBy} active={selected === config.rowId(row)} onOpen={(hint) => openRow(config.rowId(row), hint)} />
                ))}
                {section.rows.length === 0 && <p className="border-b px-12 py-3 text-xs text-muted-foreground">沒有項目</p>}
              </CollapsibleContent>
            </Collapsible>
          ))
        )}
      </div>

      {config.open.peek && (
        <Sheet modal={false} open={selectedRow !== null} onOpenChange={(open) => !open && setSelected(null)}>
          <SheetContent
            side="right"
            showCloseButton={false}
            // 點列表的別一列是換內容，不是關閉
            onInteractOutside={(e) => {
              if ((e.target as HTMLElement | null)?.closest?.('[data-list-row]')) e.preventDefault();
            }}
            className="w-full gap-0 p-0 shadow-2xl data-[side=right]:w-[min(640px,100vw)] data-[side=right]:sm:max-w-[min(640px,100vw)]"
          >
            {selectedRow !== null && (
              <>
                <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
                  <SheetTitle className="min-w-0 flex-1 truncate text-sm font-medium">{config.primary(selectedRow)}</SheetTitle>
                  {fullPageHref && (
                    <Button asChild variant="outline" size="sm">
                      <Link href={fullPageHref}>
                        <Maximize2 />
                        開啟完整頁
                      </Link>
                    </Button>
                  )}
                  <SheetClose asChild>
                    <Button variant="ghost" size="icon-sm" aria-label="關閉">
                      <X />
                    </Button>
                  </SheetClose>
                </div>
                <SheetDescription className="sr-only">{config.title}的摘要</SheetDescription>
                <div key={`${selected}:${peekHint.nonce}`} className="min-h-0 flex-1 overflow-y-auto p-6">{config.open.peek(selectedRow, peekHint.hint)}</div>
              </>
            )}
          </SheetContent>
        </Sheet>
      )}
    </ReuiRoot>
  );
}

function ListRow<Row>({
  config,
  row,
  columns,
  groupBy,
  active,
  onOpen,
}: {
  config: ListConfig<Row>;
  row: Row;
  columns: ColumnDef<Row>[];
  groupBy: string;
  active: boolean;
  onOpen: (hint?: string) => void;
}) {
  const archived = config.isArchived?.(row) ?? false;
  const actions = config.rowActions?.(row) ?? [];
  // 設了 rowMenu 時沒有直接顯示的按鈕，全部在選單裡
  const direct = config.rowMenu ? undefined : actions[0];
  const menuActions = config.rowMenu ? actions : actions.slice(1);
  const menuLabel = config.rowMenu?.label ?? '更多操作';
  // 互動欄不截斷：按鈕被裁掉時仍在 Tab 順序裡，焦點外框看不到（#1158）
  const cellClass = (c: ColumnDef<Row>) => cn('shrink-0 items-center gap-1 text-xs text-muted-foreground', !c.interactive && 'truncate', c.hideBelow ? HIDE_BELOW[c.hideBelow] : 'flex', c.widthClass, c.align === 'end' && 'justify-end text-right');
  // 有儲存格裡放按鈕時，整列的點擊區是蓋在底下的一顆按鈕或連結，內容浮在上面且不吃點擊，只有互動的儲存格吃點擊
  const overlay = columns.some((c) => c.interactive);
  const body = (
    <>
      {config.leading?.(row, groupBy)}
      <span className="min-w-0 shrink truncate font-medium">{config.primary(row)}</span>
      <span className="flex-1" />
      {columns.map((c) => (
        <span key={c.id} className={cn(cellClass(c), overlay && c.interactive && 'relative [&>*]:pointer-events-auto')}>
          {c.render(row, { openPeek: onOpen })}
        </span>
      ))}
    </>
  );
  // 有 direct 且回傳網址的列直接換頁；其餘有 peek 就開摘要，沒有 peek 就連到詳情
  const href = config.open.peek ? (config.open.direct?.(row) ?? null) : config.open.href(row);
  const rowClass = 'flex min-h-11 min-w-0 flex-1 items-center gap-3 px-6 text-left text-sm';
  return (
    <div data-list-row className={cn('relative flex items-center border-b hover:bg-accent/60', active && 'bg-accent', archived && 'text-muted-foreground')}>
      {href !== null && overlay ? (
        <>
          <Link href={href} aria-current={active || undefined} className="absolute inset-0 focus-visible:outline-2 focus-visible:outline-ring">
            <span className="sr-only">{config.rowName(row)}</span>
          </Link>
          <div className={cn(rowClass, 'pointer-events-none relative')}>{body}</div>
        </>
      ) : href !== null ? (
        <Link href={href} className={rowClass}>
          {body}
        </Link>
      ) : overlay ? (
        <>
          <button type="button" onClick={() => onOpen()} aria-current={active || undefined} className="absolute inset-0 focus-visible:outline-2 focus-visible:outline-ring">
            <span className="sr-only">{config.rowName(row)}</span>
          </button>
          <div className={cn(rowClass, 'pointer-events-none relative')}>{body}</div>
        </>
      ) : (
        <button type="button" onClick={() => onOpen()} aria-current={active || undefined} className={rowClass}>
          {body}
        </button>
      )}
      {actions.length > 0 && (
        <div className="relative flex shrink-0 items-center gap-1 pr-4">
          {direct && (
            <Button variant="ghost" size="sm" className={direct.danger ? 'text-destructive' : undefined} onClick={direct.onSelect} aria-label={`${direct.label}：${config.rowName(row)}`}>
              {direct.label}
            </Button>
          )}
          {menuActions.length > 0 && (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label={`${menuLabel}：${config.rowName(row)}`}>
                  <MoreHorizontal />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                {config.rowMenu && <DropdownMenuLabel>{config.rowMenu.label}</DropdownMenuLabel>}
                {menuActions.map((a) => (
                  <DropdownMenuItem key={a.id} variant={a.danger ? 'destructive' : undefined} onSelect={a.onSelect}>
                    {a.label}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuContent>
            </DropdownMenu>
          )}
        </div>
      )}
    </div>
  );
}

function DisplayMenu<Row>({
  config,
  state,
  onChange,
  archivedCount,
}: {
  config: ListConfig<Row>;
  state: ViewState;
  onChange: (patch: Partial<ViewState>) => void;
  archivedCount: number;
}) {
  const row = (label: string, control: React.ReactNode) => (
    <div className="flex items-center justify-between gap-3 py-1.5 text-sm">
      <span className="text-muted-foreground">{label}</span>
      {control}
    </div>
  );
  const select = (value: string, options: { value: string; label: string }[], on: (v: string) => void, label: string) => (
    <Select value={value} onValueChange={on}>
      <SelectTrigger size="sm" className="w-32" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {options.map((o) => (
          <SelectItem key={o.value} value={o.value}>
            {o.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
  const groupOptions = [...config.groupings.map((g) => ({ value: g.id, label: g.label })), { value: NO_GROUPING, label: '不分組' }];
  const orderOptions = config.orders.map((o) => ({ value: o.id, label: o.label }));
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size="sm">
          <SlidersHorizontal />
          顯示
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">
        <div className="border-b pb-2">
          {row('分組', select(state.groupBy, groupOptions, (groupBy) => onChange({ groupBy }), '分組'))}
          {row('排序', select(state.orderBy, orderOptions, (orderBy) => onChange({ orderBy }), '排序'))}
          {row(
            '排序方向',
            select(state.direction, [{ value: 'asc', label: '由小到大' }, { value: 'desc', label: '由大到小' }], (d) => onChange({ direction: d === 'desc' ? 'desc' : 'asc' }), '排序方向'),
          )}
        </div>
        <div className="border-b py-2">
          {row('顯示空的分組', <Switch size="sm" checked={state.showEmptyGroups} onCheckedChange={(showEmptyGroups) => onChange({ showEmptyGroups })} aria-label="顯示空的分組" />)}
          {config.isArchived &&
            archivedCount > 0 &&
            row(`顯示已封存（${archivedCount}）`, <Switch size="sm" checked={state.showArchived} onCheckedChange={(showArchived) => onChange({ showArchived })} aria-label="顯示已封存" />)}
        </div>
        <div className="pt-2">
          <div className="mb-2 text-sm text-muted-foreground">顯示欄位</div>
          <div className="flex flex-wrap gap-1.5">
            {config.columns.map((c) => {
              const on = state.columns.includes(c.id);
              return (
                <button
                  key={c.id}
                  type="button"
                  aria-pressed={on}
                  onClick={() => onChange({ columns: config.columns.map((x) => x.id).filter((id) => (id === c.id ? !on : state.columns.includes(id))) })}
                  className={cn('min-h-6 rounded-md border px-2 py-1 text-xs transition-colors', on ? 'bg-accent text-foreground' : 'text-muted-foreground hover:text-foreground')}
                >
                  {c.label}
                </button>
              );
            })}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** 一張列表什麼都還沒有：寫原因與去處，動作用 outline（不和頁首的 primary 並列，backoffice-ui 空狀態規則）。 */
function EmptyState({ empty }: { empty: ListConfig<unknown>['empty'] }) {
  return (
    <div className="flex flex-col items-center gap-4 px-6 py-24 text-center text-sm">
      <p className="max-w-md text-muted-foreground">{empty.reason}</p>
      {empty.action && (
        <Button asChild variant="outline" size="sm">
          <Link href={empty.action.href}>{empty.action.label}</Link>
        </Button>
      )}
    </div>
  );
}
