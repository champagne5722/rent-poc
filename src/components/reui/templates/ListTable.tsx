'use client';

import { useEffect, useId, useReducer, useRef, useState, type RefObject } from 'react';
import Link from 'next/link';
import { ArrowDown, ArrowUp, ChevronDown, ChevronLeft, ChevronRight, ChevronsUpDown, CirclePlus, Minus, Search, X } from 'lucide-react';
import FilterBar from '@/components/reui/patterns/FilterBar';
import { StatusBadge } from '@/components/reui/patterns/ListRow';
import { Badge } from '@/components/reui/ui/badge';
import { Button } from '@/components/reui/ui/button';
import { Checkbox } from '@/components/reui/ui/checkbox';
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from '@/components/reui/ui/dropdown-menu';
import { Empty, EmptyContent, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/reui/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/reui/ui/popover';
import { Separator } from '@/components/reui/ui/separator';
import { Skeleton } from '@/components/reui/ui/skeleton';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/ui/table';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/reui/ui/tooltip';
import { cn } from '@/lib/utils';
import {
  PAGE_SIZES,
  formatAmount,
  hasConditions,
  initialListState,
  listReducer,
  pageSelection,
  queryOf,
  runQuery,
  titleOf,
  type ListAction,
  type ListCellValue,
  type ListColumn,
  type ListColumnKind,
  type ListFacet,
  type ListQuery,
  type ListResult,
  type ListTableData,
  type ListTableRow,
} from './list-table';
import { useListOrder } from './use-list-order';

// 列表版型的資料表（#1222）：工具列、欄位標題、資料列、分頁。搜尋、篩選、排序、分頁與選取的規則在 list-table.ts。
// 組成照 shadcn/ui 的 Tasks 範例（data-table、data-table-toolbar、data-table-faceted-filter、data-table-pagination、data-table-column-header）：
//   https://github.com/shadcn-ui/ui/tree/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/tasks/components
//   授權：MIT，Copyright (c) 2023 shadcn。
// 和範例不同的地方：不用 @tanstack/react-table 與 cmdk，篩選的選項是 Popover 加 Checkbox；主要動作在頁首，不在工具列（G14）；
//   每頁筆數用選單，不用下拉欄位：可以填寫的欄位只在篩選列（G8）。
// 整列都能點，但只有物件名稱是連結，連結的範圍用 ::after 蓋滿整列。
//   列除了 relative 另加 translate-0：較舊的 Safari 不把 position: relative 的 <tr> 當成定位的基準，每一列都會連到最後一列。位移是 0，畫面不變。
// 表格是固定欄寬（table-fixed），長的字截短，所以再長的資料也不會把表格撐寬；滑鼠移到那一列或鍵盤聚焦時，提示寫出被截短的全文。視窗很窄時表格自己橫向捲動。
// 勾選多筆是選用的，預設關閉。只有設計系統展示站開啟，產品的列表要不要開由使用者決定（docs/ui/list-spec.md「刻意不做」）。

/** 勾選多筆：批次操作的動作。沒有傳就沒有勾選欄。 */
export interface ListSelection {
  actions: readonly { id: string; label: string; /** 按了之後顯示的話。 */ doneText: string }[];
}

export type ListStatusView = { kind: 'loading' } | { kind: 'error'; text: string; retry: { label: string; href: string } };

export interface ListTableProps {
  tables: readonly ListTableData[];
  filterLabel: string;
  selection?: ListSelection;
  status?: ListStatusView;
}

type Dispatch = (action: ListAction) => void;

const WIDTH: Record<ListColumnKind, string> = { title: '', text: 'w-32', status: 'w-32', days: 'w-22', amount: 'w-28', date: 'w-30' };
const SKELETON_ROWS = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j'] as const;
const isNumeric = (kind: ListColumnKind) => kind === 'amount';

function FacetFilter({ facet, picked, counts, disabled, onChange }: { facet: ListFacet; picked: readonly string[]; counts: Readonly<Record<string, number>>; disabled: boolean; onChange: (next: readonly string[]) => void }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const shown = facet.options.filter((option) => picked.includes(option));
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" className="border-dashed" disabled={disabled} data-facet={facet.key}>
          <CirclePlus aria-hidden />
          {facet.label}
          {shown.length > 0 && (
            <>
              <Separator orientation="vertical" className="mx-1 data-vertical:h-4 data-vertical:self-auto" />
              {shown.length > 2 ? (
                <Badge variant="secondary">已選 {shown.length} 項</Badge>
              ) : (
                shown.map((option) => (
                  <Badge key={option} variant="secondary">
                    {option}
                  </Badge>
                ))
              )}
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={facet.label} className="w-56 gap-0 p-1">
        <div role="group" aria-label={facet.label}>
          {facet.options.map((option, i) => (
            <label key={option} htmlFor={`${id}-${i}`} className="flex h-9 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-muted">
              <Checkbox id={`${id}-${i}`} checked={picked.includes(option)} onCheckedChange={(checked) => onChange(checked === true ? [...picked, option] : picked.filter((p) => p !== option))} />
              <span className="min-w-0 flex-1 truncate">{option}</span>
              <span className="text-muted-foreground tabular-nums">{counts[option] ?? 0}</span>
            </label>
          ))}
        </div>
        <Separator className="my-1" />
        <div className="flex justify-between gap-2">
          <Button
            type="button"
            variant="ghost"
            disabled={shown.length === 0}
            onClick={() => {
              onChange([]);
              // 關掉面板，鍵盤的焦點才會回到篩選按鈕
              setOpen(false);
            }}
          >
            清除
          </Button>
          <Button type="button" variant="ghost" onClick={() => setOpen(false)}>
            關閉
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}

function SortHead({ column, query, disabled, dispatch }: { column: ListColumn; query: ListQuery; disabled: boolean; dispatch: Dispatch }) {
  const direction = query.sort?.key === column.key ? query.sort.direction : undefined;
  const Icon = direction === 'asc' ? ArrowUp : direction === 'desc' ? ArrowDown : ChevronsUpDown;
  return (
    <TableHead scope="col" data-kind={column.kind} aria-sort={direction === 'asc' ? 'ascending' : direction === 'desc' ? 'descending' : 'none'} className={cn(WIDTH[column.kind], isNumeric(column.kind) && 'text-right')}>
      {/* 靠右的欄把圖示放在字的左邊，欄位名稱的右緣才和數字對齊 */}
      <Button type="button" variant="ghost" size="sm" disabled={disabled} className={cn('font-semibold', isNumeric(column.kind) ? '-mr-2.5 flex-row-reverse' : '-ml-2.5')} onClick={() => dispatch({ type: 'sort', key: column.key })}>
        {column.label}
        <Icon aria-hidden className={direction ? undefined : 'text-muted-foreground'} />
      </Button>
    </TableHead>
  );
}

function CellValue({ column, value }: { column: ListColumn; value: ListCellValue }) {
  if (value === undefined) return null;
  if (typeof value === 'object') return <StatusBadge status={value} />;
  if (column.kind === 'days') return <span className={column.warnFrom !== undefined && Number(value) >= column.warnFrom ? 'text-warning tabular-nums' : 'text-muted-foreground tabular-nums'}>等 {value} 天</span>;
  if (column.kind === 'amount') return <span data-copy="data" className="tabular-nums">{formatAmount(Number(value))}</span>;
  if (column.kind === 'date') return <time data-copy="data" dateTime={String(value)} className="text-muted-foreground tabular-nums">{value}</time>;
  return (
    <span data-clip className="block truncate">
      {value}
    </span>
  );
}

/** 勾選框。在蓋滿整列的連結上面（z-10），點它不會進詳情；可以按的範圍是外層的 label。 */
function RowCheckbox({ name, checked, onChange, inputRef }: { name: string; checked: boolean | 'indeterminate'; onChange: (checked: boolean) => void; inputRef?: RefObject<HTMLButtonElement | null> }) {
  const id = useId();
  return (
    <label htmlFor={id} data-slot="row-select" className="relative z-10 flex h-9 w-6 cursor-pointer items-center">
      {/* 部分選取：基礎元件也畫打勾，容易看成全選。把打勾變透明，換成橫線 */}
      <Checkbox ref={inputRef} id={id} aria-label={name} checked={checked} onCheckedChange={(next) => onChange(next === true)} className={cn(checked === 'indeterminate' && 'border-primary bg-primary text-transparent')} />
      {checked === 'indeterminate' && <Minus aria-hidden className="pointer-events-none absolute left-0 size-4 p-0.5 text-primary-foreground" />}
      <span className="sr-only">{name}</span>
    </label>
  );
}

/** 這一列裡被截短的字的全文。 */
const clippedTexts = (row: HTMLElement | null): string[] => Array.from(row?.querySelectorAll<HTMLElement>('[data-clip]') ?? []).flatMap((el) => (el.scrollWidth > el.clientWidth ? [el.textContent ?? ''] : []));

/** 滑鼠離開後多久收起提示：夠從列移到提示上（中間會經過上一列的邊緣）。 */
const TIP_CLOSE_DELAY = 300;

function DataRow({ table, row, selected, dispatch }: { table: ListTableData; row: ListTableRow; /** 沒有開啟勾選時不傳。 */ selected?: boolean; dispatch: Dispatch }) {
  const title = titleOf(table, row);
  const rowRef = useRef<HTMLTableRowElement>(null);
  // 連結蓋滿整列，所以提示掛在連結上，一次寫出這一列所有被截短的字；沒有被截短的列不出現提示
  const [clipped, setClipped] = useState<readonly string[]>([]);
  // 元件庫在滑鼠離開後要等下一次移動才判斷要不要收起；滑鼠很快移到別列就停住時，沒有下一次移動，提示會一直留著（#1222）。
  // 所以離開列或提示後自己計時收起，移回列或移到提示上就取消
  const closeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const keepTip = () => clearTimeout(closeTimer.current);
  const closeTipSoon = () => {
    clearTimeout(closeTimer.current);
    closeTimer.current = setTimeout(() => setClipped([]), TIP_CLOSE_DELAY);
  };
  useEffect(() => () => clearTimeout(closeTimer.current), []);
  return (
    <TableRow ref={rowRef} data-state={selected ? 'selected' : undefined} className="relative translate-0">
      {selected !== undefined && (
        <TableCell className="py-0">
          <RowCheckbox name={`選取 ${title}`} checked={selected} onChange={() => dispatch({ type: 'select-row', id: row.id })} />
        </TableCell>
      )}
      {table.columns.map((column) => (
        <TableCell key={column.key} data-kind={column.kind} className={cn('h-(--row-height) py-0', isNumeric(column.kind) && 'text-right')}>
          {column.kind === 'title' ? (
            <Tooltip open={clipped.length > 0} onOpenChange={(open) => setClipped(open ? clippedTexts(rowRef.current) : [])}>
              <TooltipTrigger asChild onPointerEnter={keepTip} onPointerLeave={closeTipSoon}>
                <Link href={row.href} prefetch={false} className="flex h-9 items-center outline-none after:absolute after:inset-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset">
                  <span data-clip className="truncate">
                    {title}
                  </span>
                </Link>
              </TooltipTrigger>
              <TooltipContent align="start" onPointerEnter={keepTip} onPointerLeave={closeTipSoon}>
                <span className="flex flex-col">
                  {clipped.map((text) => (
                    <span key={text}>{text}</span>
                  ))}
                </span>
              </TooltipContent>
            </Tooltip>
          ) : (
            <CellValue column={column} value={row.values[column.key]} />
          )}
        </TableCell>
      ))}
    </TableRow>
  );
}

function Pager({ result, query, dispatch, onPage }: { result: ListResult; query: ListQuery; dispatch: Dispatch; onPage: (page: number) => void }) {
  const step = (kind: 'prev' | 'next', page: number, children: React.ReactNode) => {
    const off = page < 1 || page > result.pageCount;
    // aria-disabled 而不是 disabled：翻到最後一頁時按鈕停用，鍵盤的焦點仍留在按鈕上
    return (
      <Button type="button" variant="outline" aria-disabled={off || undefined} data-step={kind} className="aria-disabled:cursor-not-allowed aria-disabled:opacity-50" onClick={() => !off && onPage(page)}>
        {children}
      </Button>
    );
  };
  return (
    <div className="flex flex-wrap items-center gap-4">
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="outline">
            每頁 {query.pageSize} 筆
            <ChevronDown aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" aria-label="每頁筆數">
          <DropdownMenuRadioGroup value={String(query.pageSize)} onValueChange={(size) => dispatch({ type: 'query', patch: { pageSize: Number(size) } })}>
            {PAGE_SIZES.map((size) => (
              <DropdownMenuRadioItem key={size} value={String(size)}>
                {size} 筆
              </DropdownMenuRadioItem>
            ))}
          </DropdownMenuRadioGroup>
        </DropdownMenuContent>
      </DropdownMenu>
      <span className="text-muted-foreground tabular-nums">
        第 {result.page}／共 {result.pageCount} 頁
      </span>
      <div className="flex items-center gap-2">
        {step(
          'prev',
          result.page - 1,
          <>
            <ChevronLeft aria-hidden />
            上一頁
          </>,
        )}
        {step(
          'next',
          result.page + 1,
          <>
            下一頁
            <ChevronRight aria-hidden />
          </>,
        )}
      </div>
    </div>
  );
}

/** 已選幾筆、取消選取與批次動作。放在分頁那一排的右端，出現時表格不會往下跳。 */
function BatchBar({ selection, selected, onNone }: { selection: ListSelection; selected: readonly string[]; onNone: () => void }) {
  const key = selected.join('\n');
  // 記下按的時候選了哪些：選取改變後，上一次的結果就不再顯示
  const [done, setDone] = useState<{ key: string; text: string } | null>(null);
  const count = selected.length;
  return (
    <div role="group" aria-label="批次操作" data-slot="batch-bar" className="ml-auto flex flex-wrap items-center justify-end gap-2">
      <p role="status" className="tabular-nums">
        {count > 0 && <span>已選 {count} 筆</span>}
        {count > 0 && done?.key === key && <span className="ml-2 text-muted-foreground">{done.text}</span>}
      </p>
      {count > 0 && (
        <>
          <Button type="button" variant="ghost" onClick={onNone}>
            取消選取
          </Button>
          {selection.actions.map((action) => (
            <Button key={action.id} type="button" variant="outline" onClick={() => setDone({ key, text: action.doneText })}>
              {action.label}
            </Button>
          ))}
        </>
      )}
    </div>
  );
}

export default function ListTable({ tables, filterLabel, selection, status }: ListTableProps) {
  const [state, dispatch] = useReducer((s: ReturnType<typeof initialListState>, a: ListAction) => listReducer(tables, s, a), tables, initialListState);
  const rootRef = useRef<HTMLDivElement>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const selectAllRef = useRef<HTMLButtonElement>(null);
  const table = tables.find((t) => t.id === state.tableId) ?? tables[0];
  const searchId = useId();
  const query = queryOf(state, table);
  const selected = state.selected.filter((id) => table.rows.some((row) => row.id === id));
  const result = runQuery(table, query);
  useListOrder(status ? [] : result.rows.map((row) => row.href));

  const blocked = status !== undefined;
  // 清除後「清除篩選」會消失，焦點移到搜尋框，鍵盤才不會迷路
  const clear = () => {
    dispatch({ type: 'clear' });
    searchRef.current?.focus();
  };
  const clearButton = (variant: 'ghost' | 'outline') => (
    <Button type="button" variant={variant} onClick={clear}>
      清除篩選
      <X aria-hidden />
    </Button>
  );
  const message = (text: string, action?: React.ReactNode, alert = false) => (
    <Empty role={alert ? 'alert' : undefined}>
      <EmptyHeader>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  );

  const grid = (
    <Table aria-label={table.label} aria-busy={status?.kind === 'loading' || undefined} className="min-w-200 table-fixed border-collapse">
      <TableHeader>
        <TableRow>
          {selection && (
            <TableHead scope="col" className="w-12">
              {status ? <span className="sr-only">選取</span> : <RowCheckbox name="選取這一頁" inputRef={selectAllRef} checked={pageSelection(selected, result.pageRows)} onChange={(checked) => dispatch({ type: 'select-page', checked })} />}
            </TableHead>
          )}
          {table.columns.map((column) => (
            <SortHead key={column.key} column={column} query={query} disabled={blocked} dispatch={dispatch} />
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {status?.kind === 'loading'
          ? SKELETON_ROWS.map((id) => (
              <TableRow key={id}>
                {selection && <TableCell className="py-0" />}
                {table.columns.map((column) => (
                  <TableCell key={column.key} className="h-(--row-height) py-0">
                    <Skeleton className={cn('h-4 w-3/4', isNumeric(column.kind) && 'ml-auto')} />
                  </TableCell>
                ))}
              </TableRow>
            ))
          : result.pageRows.map((row) => <DataRow key={row.id} table={table} row={row} selected={selection ? selected.includes(row.id) : undefined} dispatch={dispatch} />)}
      </TableBody>
    </Table>
  );

  const body = (() => {
    if (status?.kind === 'error') {
      return message(
        status.text,
        <Button asChild variant="outline">
          <a href={status.retry.href}>{status.retry.label}</a>
        </Button>,
        true,
      );
    }
    if (status?.kind === 'loading') {
      return (
        <>
          <div role="progressbar" aria-label="載入中" className="sr-only" />
          {grid}
        </>
      );
    }
    if (table.rows.length === 0) return message(table.emptyText);
    return (
      <>
        {result.total === 0 ? message(table.noMatchText, clearButton('outline')) : grid}
        <div data-slot="list-footer" className="flex min-h-14 flex-wrap items-center justify-between gap-4 border-t px-4 py-2">
          <p role="status" className="text-muted-foreground tabular-nums">
            {result.total === 0 ? '共 0 筆' : `共 ${result.total} 筆，第 ${result.from} 到 ${result.to} 筆`}
          </p>
          {result.total > 0 && (
            <Pager
              result={result}
              query={query}
              dispatch={dispatch}
              onPage={(page) => {
                dispatch({ type: 'query', patch: { page } });
                rootRef.current?.closest('[data-scroll-region]')?.scrollTo({ top: 0 });
              }}
            />
          )}
        </div>
      </>
    );
  })();

  const toolbar = (
    <FilterBar label={filterLabel} inset="table">
      {(tables.length > 1 || selection) && (
        <div className="flex min-h-(--control-height) w-full flex-wrap items-center gap-2">
          {tables.length > 1 && (
            <TabsList aria-label={filterLabel}>
              {tables.map((t) => (
                <TabsTrigger key={t.id} value={t.id} className="px-3">
                  {t.label}
                  {!status && <span className="text-muted-foreground tabular-nums">{t.rows.length}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          )}
          {selection && !status && (
            <BatchBar
              selection={selection}
              selected={selected}
              onNone={() => {
                dispatch({ type: 'select-none' });
                selectAllRef.current?.focus();
              }}
            />
          )}
        </div>
      )}
      <InputGroup className="w-72">
        <InputGroupAddon>
          <Search aria-hidden />
          <label htmlFor={searchId}>搜尋</label>
        </InputGroupAddon>
        <InputGroupInput
          ref={searchRef}
          id={searchId}
          name="search"
          type="search"
          aria-label={table.search.label}
          placeholder={table.search.placeholder}
          autoComplete="off"
          value={query.search}
          disabled={blocked}
          onChange={(event) => dispatch({ type: 'query', patch: { search: event.target.value } })}
        />
      </InputGroup>
      {table.facets.map((facet) => (
        <FacetFilter
          key={`${table.id}-${facet.key}`}
          facet={facet}
          picked={query.facets[facet.key] ?? []}
          counts={result.counts[facet.key]}
          disabled={blocked}
          onChange={(picked) => dispatch({ type: 'query', patch: { facets: { ...query.facets, [facet.key]: picked } } })}
        />
      ))}
      {!blocked && hasConditions(query) && clearButton('ghost')}
    </FilterBar>
  );

  if (tables.length < 2) {
    return (
      <div ref={rootRef}>
        {toolbar}
        {body}
      </div>
    );
  }
  return (
    <Tabs ref={rootRef} value={table.id} onValueChange={(id) => dispatch({ type: 'table', id })} className="gap-0">
      {toolbar}
      {tables.map((t) => (
        <TabsContent key={t.id} value={t.id}>
          {t.id === table.id && body}
        </TabsContent>
      ))}
    </Tabs>
  );
}
