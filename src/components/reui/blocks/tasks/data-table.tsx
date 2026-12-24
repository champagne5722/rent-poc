"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/dashboard/components/data-table.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
//   與 https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/tasks/components/data-table.tsx（同授權）
// 分頁籤列照 Dashboard 範例；表格的外框、白底表頭、列高、勾選欄、列尾的「⋯」與分頁列照 Tasks 範例（官方範例圖就是這兩頁）。
// 和原檔不同的地方（#1222）：
//   元件用官方工具裝進來的那一組（@/components/reui/official/ui，做法見 docs/agents/ui.md）；IconPlaceholder 換成同名的 lucide 圖示；不用 zod，資料的形狀是 templates/list-table.ts 的 ListTableData。
//   features 用 Tasks 的那一份（多了篩選的選項筆數），工具列用 Tasks 的 data-table-toolbar，放在表格上面。
//   分頁籤是傳進來的幾張資料表（合約、應收款項），每張有自己的工具列、排序、篩選、勾選與分頁；切換分頁不清掉另一張的條件。
//   分頁籤上的筆數標籤原檔是 size-5（20px 見方），三位數會被裁掉，改成高 20px、最小寬 20px。
//   列尾的「⋯」（Tasks 的 data-table-row-actions）只放這一列真的能做的事：查看（連到詳情）。原檔的 Edit、Make a copy、Labels、Delete 沒有對應的功能。
//   拿掉的互動：拖曳排序（@dnd-kit）、列內的 Target 與 Limit 輸入框、Reviewer 的下拉指派、
//     點標題開的抽屜（Drawer 與圖表）、Add Section。建立的動作（action）照 Tasks 放在工具列右端。
//   Customize Columns 換成 Tasks 工具列的「顯示欄位」選單（data-table-view-options），放在工具列右邊；欄位寫 hidden 的預設不顯示。
//   欄位依種類畫：物件名稱是換頁的連結，範圍蓋滿整列，是這一列唯一的連結；狀態用狀態標籤（status-tag.tsx）；金額靠右、有千分位與「元」。
//   物件名稱太長時截短（max-w-md，448px；Tasks 範例是 500px，多了承租人與金額兩欄，1280 寬的螢幕放不下），滑鼠移到那一列或鍵盤聚焦時，提示寫出被截短的全文；離開後自己收起。
//   勾選框外包 24px 見方的 label（點擊範圍到 24px）；分頁列左邊寫已選幾筆（照原檔只算符合目前條件的列），有選的時候接著放批次動作。沒有勾選時寫共幾筆、這一頁是第幾到第幾筆。
//   搜尋與排序的規則用版型的那一份（templates/list-table.ts 的 matchesSearch、compareValues、secondSort），這裡不另寫。
//   排序：資料表寫了第二順序（thenBy）時，換排序後也一直排在最後。
//   換每頁筆數或換頁後，捲回清單的頂端（原本停在清單底部）。
//   載入中是骨架列，讀取失敗與本來就沒有資料用 Empty；搜尋或篩選沒有結果用原檔的「No results.」那一列。
//   正式頁給 storageKey 時，使用者調過的欄位（顯示或隱藏）與排序存在瀏覽器（stored-view.ts），重新整理後還在；原型與展示站不給，每次都是預設。原檔沒有這個行為，是舊的案件列表原有的功能（#1392）。
//   文字改中文。
import * as React from "react"
import Link from "next/link"
import {
  useTable,
  type ColumnDef,
  type ColumnFiltersState,
  type ColumnVisibilityState,
  type PaginationState,
  type RowSelectionState,
  type SortingState,
  type Updater,
} from "@tanstack/react-table"
import {
  ChevronLeftIcon,
  ChevronRightIcon,
  ChevronsLeftIcon,
  ChevronsRightIcon,
  MoreHorizontalIcon,
} from "lucide-react"

import { Badge } from "@/components/reui/official/ui/badge"
import { Button } from "@/components/reui/official/ui/button"
import { Checkbox } from "@/components/reui/official/ui/checkbox"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/reui/official/ui/dropdown-menu"
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
} from "@/components/reui/official/ui/empty"
import { Label } from "@/components/reui/official/ui/label"
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/reui/official/ui/select"
import { Skeleton } from "@/components/reui/official/ui/skeleton"
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/reui/official/ui/table"
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "@/components/reui/official/ui/tabs"
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/reui/official/ui/tooltip"
import {
  cellText,
  compareValues,
  formatAmount,
  matchesSearch,
  secondSort,
  type ListColumn,
  type ListTableData,
  type ListTableRow,
} from "@/components/reui/templates/list-table"

import {
  DataTableColumnHeader,
  primarySort,
} from "./data-table-column-header"
import { features, type TasksTableFeatures } from "./data-table-features"
import { DataTableToolbar } from "./data-table-toolbar"
import { StatusTag } from "./status-tag"
import { restoreStoredView, storedViewOf } from "./stored-view"

export interface DataTableSelection {
  actions: readonly { id: string; label: string; /** 按了之後顯示的話。 */ doneText: string }[]
}

export type DataTableStatus =
  | { kind: "loading" }
  | { kind: "error"; text: string; retry: { label: string; href: string } }

export interface DataTableProps {
  tables: readonly ListTableData[]
  /** 工具列給報讀器的名稱。 */
  label: string
  selection?: DataTableSelection
  status?: DataTableStatus
  /** 目前分頁符合條件的全部列（不只這一頁）的網址，依目前的排序。詳情頁據此顯示「第 n／共 m」。 */
  onOrderChange?: (hrefs: readonly string[]) => void
  /** 工具列右端的主要動作（Tasks 的 Add Task 的位置）。 */
  action?: React.ReactNode
  /** 給了時，欄位顯示與排序存在瀏覽器的這個鍵（正式頁用，#1392）；展示站與原型不給，每次都是預設。 */
  storageKey?: string
}

const PAGE_SIZES = [10, 20, 30, 40, 50]
const SKELETON_ROWS = ["a", "b", "c", "d", "e", "f", "g", "h", "i", "j"]

/** 主要排序之後一直接著第二順序（沒有寫、或主要排序就是那一欄時不加）。 */
function withThenBy(table: ListTableData, sorting: SortingState): SortingState {
  const [first] = sorting
  if (!first) return sorting
  const then = secondSort(table, first.id)
  return then ? [first, { id: then.key, desc: then.direction === "desc" }] : [first]
}

function initialSorting(table: ListTableData): SortingState {
  return table.sort
    ? withThenBy(table, [
        { id: table.sort.key, desc: table.sort.direction === "desc" },
      ])
    : []
}

/** 被截短的字的全文。 */
const clippedTexts = (row: HTMLElement | null): string[] =>
  Array.from(row?.querySelectorAll<HTMLElement>("[data-clip]") ?? []).flatMap(
    (el) => (el.scrollWidth > el.clientWidth ? [el.textContent ?? ""] : [])
  )

/** 滑鼠離開後多久收起提示：夠從列移到提示上。 */
const TIP_CLOSE_DELAY = 300

/** 物件名稱：這一列唯一的連結，範圍蓋滿整列。被截短時，提示寫出全文。 */
function TitleLink({ href, title }: { href: string; title: string }) {
  const ref = React.useRef<HTMLAnchorElement>(null)
  const [clipped, setClipped] = React.useState<readonly string[]>([])
  // 元件庫在滑鼠離開後要等下一次移動才判斷要不要收起；滑鼠很快移到別列就停住時，提示會一直留著。
  // 所以離開連結或提示後自己計時收起，移回來就取消
  const closeTimer = React.useRef<ReturnType<typeof setTimeout>>(undefined)
  const keepTip = () => clearTimeout(closeTimer.current)
  const closeTipSoon = () => {
    clearTimeout(closeTimer.current)
    closeTimer.current = setTimeout(() => setClipped([]), TIP_CLOSE_DELAY)
  }
  React.useEffect(() => () => clearTimeout(closeTimer.current), [])
  return (
    <Tooltip
      open={clipped.length > 0}
      onOpenChange={(open) =>
        setClipped(open ? clippedTexts(ref.current?.closest("tr") ?? null) : [])
      }
    >
      <TooltipTrigger
        asChild
        onPointerEnter={keepTip}
        onPointerLeave={closeTipSoon}
      >
        {/* 字照 Tasks 的 Title 欄（一般文字色、font-medium、太長時截短）；點了換頁到詳情，不開抽屜 */}
        <Button
          asChild
          variant="link"
          size="sm"
          className="w-fit px-0 text-left text-foreground hover:text-foreground after:absolute after:inset-0 focus-visible:ring-0 focus-visible:after:ring-3 focus-visible:after:ring-ring/50 focus-visible:after:ring-inset"
        >
          <Link ref={ref} href={href} prefetch={false}>
            <span data-clip className="max-w-md truncate font-medium">
              {title}
            </span>
          </Link>
        </Button>
      </TooltipTrigger>
      <TooltipContent
        align="start"
        onPointerEnter={keepTip}
        onPointerLeave={closeTipSoon}
      >
        <span className="flex flex-col">
          {clipped.map((text) => (
            <span key={text}>{text}</span>
          ))}
        </span>
      </TooltipContent>
    </Tooltip>
  )
}

function CellValue({ column, row }: { column: ListColumn; row: ListTableRow }) {
  const value = row.values[column.key]
  if (column.kind === "title") return <TitleLink href={row.href} title={cellText(value)} />
  if (value === undefined) return null
  if (typeof value === "object") return <StatusTag status={value} />
  if (column.kind === "days")
    return (
      <span
        className={
          column.warnFrom !== undefined && Number(value) >= column.warnFrom
            ? "text-warning tabular-nums"
            : "text-muted-foreground tabular-nums"
        }
      >
        等 {value} 天
      </span>
    )
  if (column.kind === "amount")
    return (
      <div data-copy="data" className="w-full text-right tabular-nums">
        {formatAmount(Number(value))}
      </div>
    )
  if (column.kind === "date")
    return (
      <time data-copy="data" dateTime={String(value)} className="text-muted-foreground tabular-nums">
        {value}
      </time>
    )
  return <span>{value}</span>
}

/** 列尾的「⋯」：這一列能做的事。蓋在整列連結的上面。 */
function RowActions({ href, title }: { href: string; title: string }) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative z-10 size-8 data-[state=open]:bg-muted"
        >
          <MoreHorizontalIcon aria-hidden />
          <span className="sr-only">{title}的操作</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-[160px]">
        <DropdownMenuItem asChild>
          <Link href={href} prefetch={false}>
            查看
          </Link>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function buildColumns(
  data: ListTableData,
  selectable: boolean,
  disabled: boolean
): ColumnDef<TasksTableFeatures, ListTableRow>[] {
  const titleColumn = data.columns.find((c) => c.kind === "title")
  const select: ColumnDef<TasksTableFeatures, ListTableRow> = {
    id: "select",
    // 勾選框外面包一個 24px 見方的 label：點勾選框周圍也會勾選，可點的範圍到 24px（WCAG 2.5.8），勾選框本身照原檔 16px；
    // 右邊多留 8px，全選框和第一欄的排序按鈕才不會互相蓋到
    header: ({ table }) => (
      <label htmlFor={`select-all-${data.id}`} className="-my-1 mr-1 -ml-1 flex size-6 items-center justify-center">
        <Checkbox
          id={`select-all-${data.id}`}
          checked={
            table.getIsAllPageRowsSelected() ||
            (table.getIsSomePageRowsSelected() && "indeterminate")
          }
          onCheckedChange={(value) => table.toggleAllPageRowsSelected(!!value)}
          aria-label="選取這一頁"
          disabled={disabled}
        />
      </label>
    ),
    cell: ({ row }) => (
      <label htmlFor={`select-${data.id}-${row.id}`} className="relative z-10 -my-1 mr-1 -ml-1 flex size-6 items-center justify-center">
        <Checkbox
          id={`select-${data.id}-${row.id}`}
          checked={row.getIsSelected()}
          onCheckedChange={(value) => row.toggleSelected(!!value)}
          aria-label={`選取 ${titleColumn ? cellText(row.original.values[titleColumn.key]) : row.id}`}
        />
      </label>
    ),
    enableSorting: false,
    enableHiding: false,
  }
  const columns = data.columns.map(
    (column): ColumnDef<TasksTableFeatures, ListTableRow> => ({
      id: column.key,
      accessorFn: (row) =>
        row.values[column.key] === undefined ? undefined : cellText(row.values[column.key]),
      meta: { kind: column.kind, label: column.label },
      header: ({ column: c }) => (
        <DataTableColumnHeader
          column={c}
          title={column.label}
          align={column.kind === "amount" ? "end" : "start"}
          disabled={disabled}
        />
      ),
      cell: ({ row }) => <CellValue column={column} row={row.original} />,
      sortFn: (a, b) =>
        compareValues(column, a.original.values[column.key], b.original.values[column.key]),
      // 沒有值的列兩個方向都在最後
      sortUndefined: "last",
      sortDescFirst: false,
      filterFn:
        column.kind === "title"
          ? (row, _id, value: string) => matchesSearch(data, row.original, value)
          : (row, id, value: string[]) => value.includes(row.getValue(id)),
      // 物件名稱是這一列的連結，一定顯示
      enableHiding: column.kind !== "title",
    })
  )
  const actions: ColumnDef<TasksTableFeatures, ListTableRow> = {
    id: "actions",
    header: () => <span className="sr-only">操作</span>,
    cell: ({ row }) => (
      <RowActions
        href={row.original.href}
        title={titleColumn ? cellText(row.original.values[titleColumn.key]) : row.id}
      />
    ),
    enableSorting: false,
    enableHiding: false,
  }
  return selectable ? [select, ...columns, actions] : [...columns, actions]
}

/** 一張資料表的條件。存在 DataTable，切換分頁時不清掉。 */
interface ViewState {
  columnVisibility: ColumnVisibilityState
  rowSelection: RowSelectionState
  columnFilters: ColumnFiltersState
  sorting: SortingState
  pagination: PaginationState
}

const initialViewState = (data: ListTableData): ViewState => ({
  columnVisibility: Object.fromEntries(
    data.columns.filter((c) => c.hidden).map((c) => [c.key, false])
  ),
  rowSelection: {},
  columnFilters: [],
  sorting: initialSorting(data),
  pagination: { pageIndex: 0, pageSize: 10 },
})

const apply = <T,>(updater: Updater<T>, old: T): T =>
  typeof updater === "function" ? (updater as (old: T) => T)(old) : updater

/** 一張資料表：工具列、表格、分頁列。 */
function TableView({
  data,
  label,
  selection,
  status,
  viewState,
  onViewState,
  onOrderChange,
  action,
}: {
  data: ListTableData
  label: string
  selection?: DataTableSelection
  status?: DataTableStatus
  viewState: ViewState
  onViewState: (change: (old: ViewState) => ViewState) => void
  onOrderChange?: (hrefs: readonly string[]) => void
  action?: React.ReactNode
}) {
  const rootRef = React.useRef<HTMLDivElement>(null)
  const blocked = status !== undefined
  const { columnVisibility, rowSelection, columnFilters, sorting, pagination } = viewState
  const setColumnVisibility = (u: Updater<ColumnVisibilityState>) => onViewState((old) => ({ ...old, columnVisibility: apply(u, old.columnVisibility) }))
  const setRowSelection = (u: Updater<RowSelectionState>) => onViewState((old) => ({ ...old, rowSelection: apply(u, old.rowSelection) }))
  const setColumnFilters = (u: Updater<ColumnFiltersState>) => onViewState((old) => ({ ...old, columnFilters: apply(u, old.columnFilters) }))
  const setSorting = (u: Updater<SortingState>) => onViewState((old) => ({ ...old, sorting: apply(u, old.sorting) }))
  const setPagination = (u: Updater<PaginationState>) => onViewState((old) => ({ ...old, pagination: apply(u, old.pagination) }))
  const [done, setDone] = React.useState<{ key: string; text: string } | null>(null)
  const columns = React.useMemo(
    () => buildColumns(data, Boolean(selection), blocked),
    [data, selection, blocked]
  )

  const table = useTable({
    features,
    data: data.rows as ListTableRow[],
    columns,
    state: {
      sorting,
      columnVisibility,
      rowSelection,
      columnFilters,
      pagination,
    },
    getRowId: (row) => row.id,
    enableRowSelection: Boolean(selection),
    enableMultiSort: false,
    onRowSelectionChange: setRowSelection,
    onColumnVisibilityChange: setColumnVisibility,
    onSortingChange: (updater: Updater<SortingState>) =>
      setSorting((old) => withThenBy(data, apply(updater, old))),
    onColumnFiltersChange: (updater: Updater<ColumnFiltersState>) => {
      setColumnFilters(updater)
      // 篩選改變後回到第 1 頁；看不到的列從選取拿掉在下面的 effect
      setPagination((p) => ({ ...p, pageIndex: 0 }))
    },
    onPaginationChange: setPagination,
  })

  const ordered = table.getPrePaginatedRowModel().rows
  const orderKey = ordered.map((row) => row.original.href + "#" + row.id).join("\n")
  React.useEffect(() => {
    if (!blocked) onOrderChange?.(ordered.map((row) => row.original.href))
    // orderKey 已經代表 ordered 的內容
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked, orderKey, onOrderChange])

  /** 換頁或換每頁筆數後，捲回清單的頂端。 */
  const toTop = () =>
    rootRef.current?.closest("[data-scroll-region]")?.scrollTo({ top: 0 })

  // 已選的筆數照原檔只算符合目前條件的列（getFilteredSelectedRowModel）
  const selectedIds = table.getFilteredSelectedRowModel().rows.map((row) => row.id)
  const selectedKey = selectedIds.join("\n")
  const filteredCount = table.getFilteredRowModel().rows.length
  const { pageIndex, pageSize } = table.state.pagination
  const pageRows = table.getRowModel().rows
  const from = filteredCount === 0 ? 0 : pageIndex * pageSize + 1
  const to = pageIndex * pageSize + pageRows.length

  const message = (text: string, next?: React.ReactNode, alert = false) => (
    <Empty role={alert ? "alert" : undefined}>
      <EmptyHeader>
        <EmptyDescription>{text}</EmptyDescription>
      </EmptyHeader>
      {next && <EmptyContent>{next}</EmptyContent>}
    </Empty>
  )

  const body = (() => {
    if (status?.kind === "error")
      return message(
        status.text,
        <Button asChild variant="outline">
          <a href={status.retry.href}>{status.retry.label}</a>
        </Button>,
        true
      )
    if (!status && data.rows.length === 0) return message(data.emptyText)
    return (
      <div className="overflow-hidden rounded-md border">
        <Table aria-label={data.label} aria-busy={status?.kind === "loading" || undefined}>
          <TableHeader>
            {table.getHeaderGroups().map((headerGroup) => (
              <TableRow key={headerGroup.id}>
                {headerGroup.headers.map((header) => {
                  const kind = (header.column.columnDef.meta as { kind?: string } | undefined)?.kind
                  const sorted = kind ? primarySort(header.column) : false
                  return (
                    <TableHead
                      key={header.id}
                      colSpan={header.colSpan}
                      scope="col"
                      data-kind={kind}
                      aria-sort={
                        kind
                          ? sorted === "asc"
                            ? "ascending"
                            : sorted === "desc"
                              ? "descending"
                              : "none"
                          : undefined
                      }
                    >
                      {header.isPlaceholder ? null : (
                        <table.FlexRender header={header} />
                      )}
                    </TableHead>
                  )
                })}
              </TableRow>
            ))}
          </TableHeader>
          <TableBody>
            {status?.kind === "loading" ? (
              SKELETON_ROWS.map((id) => (
                <TableRow key={id}>
                  {table.getVisibleLeafColumns().map((column) => (
                    <TableCell key={column.id}>
                      {/* 外層 h-8 和名稱連結同高，載入完成時列高不變 */}
                      <div className="flex h-8 items-center">
                        <Skeleton className="h-4 w-3/4" />
                      </div>
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : pageRows.length ? (
              pageRows.map((row) => (
                <TableRow
                  key={row.id}
                  data-state={row.getIsSelected() && "selected"}
                  className="relative z-0 translate-0"
                >
                  {row.getVisibleCells().map((cell) => (
                    <TableCell
                      key={cell.id}
                      data-kind={
                        (cell.column.columnDef.meta as { kind?: string } | undefined)?.kind
                      }
                    >
                      <table.FlexRender cell={cell} />
                    </TableCell>
                  ))}
                </TableRow>
              ))
            ) : (
              <TableRow>
                <TableCell colSpan={table.getVisibleLeafColumns().length} className="h-24 text-center">
                  {data.noMatchText}
                  {data.hiddenUnit && ` 有 ${data.rows.length} ${data.hiddenUnit}被隱藏。`}
                </TableCell>
              </TableRow>
            )}
          </TableBody>
        </Table>
      </div>
    )
  })()

  const showFooter = !status && data.rows.length > 0

  return (
    <div ref={rootRef} className="flex flex-col gap-4">
      <DataTableToolbar
        table={table}
        label={label}
        search={{
          column: data.columns.find((c) => c.kind === "title")?.key ?? "",
          label: data.search.label,
          placeholder: data.search.placeholder,
        }}
        facets={data.facets.map((facet) => ({
          column: facet.key,
          title: facet.label,
          options: facet.options,
        }))}
        disabled={blocked}
        action={action}
      />
      {status?.kind === "loading" && (
        <div role="progressbar" aria-label="載入中" className="sr-only" />
      )}
      {body}
      {showFooter && (
        <div data-slot="list-footer" className="flex items-center justify-between px-2">
          <div className="hidden flex-1 items-center gap-2 text-sm text-muted-foreground lg:flex">
            <p role="status" className="tabular-nums">
              {selection
                ? `已選 ${selectedIds.length} 筆，共 ${filteredCount} 筆`
                : filteredCount === 0
                  ? "共 0 筆"
                  : `共 ${filteredCount} 筆，第 ${from} 到 ${to} 筆`}
              {selection && selectedIds.length > 0 && done?.key === selectedKey && (
                <span className="ml-2">{done.text}</span>
              )}
            </p>
            {selection && selectedIds.length > 0 && (
              <div role="group" aria-label="批次操作" data-slot="batch-bar" className="flex items-center gap-2 text-foreground">
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => {
                    table.resetRowSelection()
                    // 按鈕會消失，焦點移到整頁勾選框，鍵盤才不會迷路
                    rootRef.current?.querySelector<HTMLElement>('thead [role="checkbox"]')?.focus()
                  }}
                >
                  取消選取
                </Button>
                {selection.actions.map((action) => (
                  <Button
                    key={action.id}
                    variant="outline"
                    size="sm"
                    onClick={() => setDone({ key: selectedKey, text: action.doneText })}
                  >
                    {action.label}
                  </Button>
                ))}
              </div>
            )}
          </div>
          <div className="flex w-full items-center gap-8 lg:w-fit">
            <div className="hidden items-center gap-2 lg:flex">
              <Label htmlFor={`rows-per-page-${data.id}`} className="text-sm font-medium">
                每頁筆數
              </Label>
              <Select
                value={`${table.state.pagination.pageSize}`}
                onValueChange={(value) => {
                  table.setPageSize(Number(value))
                  toTop()
                }}
              >
                <SelectTrigger className="w-[70px]" id={`rows-per-page-${data.id}`}>
                  <SelectValue placeholder={table.state.pagination.pageSize} />
                </SelectTrigger>
                <SelectContent side="top">
                  <SelectGroup>
                    {PAGE_SIZES.map((size) => (
                      <SelectItem key={size} value={`${size}`}>
                        {size}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>
            </div>
            <div className="flex w-fit items-center justify-center text-sm font-medium">
              第 {table.state.pagination.pageIndex + 1} 頁，共 {table.getPageCount()} 頁
            </div>
            <div className="ml-auto flex items-center gap-2 lg:ml-0">
              <Button
                variant="outline"
                className="hidden size-8 lg:flex"
                size="icon"
                data-step="first"
                onClick={() => {
                  table.setPageIndex(0)
                  toTop()
                }}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">第一頁</span>
                <ChevronsLeftIcon aria-hidden />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                data-step="prev"
                onClick={() => {
                  table.previousPage()
                  toTop()
                }}
                disabled={!table.getCanPreviousPage()}
              >
                <span className="sr-only">上一頁</span>
                <ChevronLeftIcon aria-hidden />
              </Button>
              <Button
                variant="outline"
                className="size-8"
                size="icon"
                data-step="next"
                onClick={() => {
                  table.nextPage()
                  toTop()
                }}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">下一頁</span>
                <ChevronRightIcon aria-hidden />
              </Button>
              <Button
                variant="outline"
                className="hidden size-8 lg:flex"
                size="icon"
                data-step="last"
                onClick={() => {
                  table.setPageIndex(table.getPageCount() - 1)
                  toTop()
                }}
                disabled={!table.getCanNextPage()}
              >
                <span className="sr-only">最後一頁</span>
                <ChevronsRightIcon aria-hidden />
              </Button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export function DataTable({
  tables,
  label,
  selection,
  status,
  onOrderChange,
  action,
  storageKey,
}: DataTableProps) {
  const [view, setView] = React.useState(tables[0]?.id ?? "")
  // 一開始就給每張表的條件（#1222）：畫面重畫時才產生的話，篩選條件每次都是新的物件，資料表當成換了篩選、跳回第 1 頁，第一次按「下一頁」就沒反應
  const [states, setStates] = React.useState<Readonly<Record<string, ViewState>>>(() =>
    Object.fromEntries(tables.map((t) => [t.id, initialViewState(t)]))
  )
  // 顯示設定存在瀏覽器（stored-view.ts）。伺服端沒有 localStorage，載入後才讀，避免和伺服端畫的不一致；讀完才開始寫
  const restored = React.useRef(false)
  React.useEffect(() => {
    if (!storageKey || restored.current) return
    restored.current = true
    let raw: string | null = null
    try {
      raw = window.localStorage.getItem(storageKey)
    } catch {
      return
    }
    // eslint-disable-next-line react-hooks/set-state-in-effect -- 只在掛載時讀一次瀏覽器的設定（和 ListWorkspace 相同）
    setStates((old) =>
      Object.fromEntries(
        tables.map((t) => {
          const base = old[t.id] ?? initialViewState(t)
          const saved = restoreStoredView(t, raw)
          if (!saved) return [t.id, base]
          return [t.id, { ...base, columnVisibility: { ...base.columnVisibility, ...saved.columnVisibility }, sorting: saved.sorting ?? base.sorting }]
        })
      )
    )
  }, [storageKey, tables])
  React.useEffect(() => {
    if (!storageKey || !restored.current) return
    try {
      window.localStorage.setItem(storageKey, storedViewOf(states))
    } catch {
      // 瀏覽器不讓存（例如私密模式額度滿了）：只是下次回到預設，不影響操作
    }
  }, [storageKey, states])
  const selectorId = React.useId()

  return (
    <Tabs
      value={view}
      onValueChange={setView}
      className="w-full flex-col justify-start gap-6"
    >
      <div className="flex items-center justify-between">
        <Label htmlFor={selectorId} className="sr-only">
          檢視
        </Label>
        <Select value={view} onValueChange={setView}>
          <SelectTrigger
            className="flex w-fit @4xl/main:hidden"
            size="sm"
            id={selectorId}
          >
            <SelectValue placeholder="選擇檢視" />
          </SelectTrigger>
          <SelectContent>
            <SelectGroup>
              {tables.map((t) => (
                <SelectItem key={t.id} value={t.id}>
                  {t.label}
                </SelectItem>
              ))}
            </SelectGroup>
          </SelectContent>
        </Select>
        <TabsList
          aria-label={label}
          className="hidden **:data-[slot=badge]:h-5 **:data-[slot=badge]:min-w-5 **:data-[slot=badge]:rounded-full **:data-[slot=badge]:bg-muted-foreground/30 **:data-[slot=badge]:px-1 @4xl/main:flex"
        >
          {tables.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {t.label} {!status && <Badge variant="secondary">{t.rows.length}</Badge>}
            </TabsTrigger>
          ))}
        </TabsList>
      </div>
      {tables.map((t) => (
        // 只掛目前的分頁；每張表的條件存在 states，切換分頁不清掉另一張的條件
        <TabsContent
          key={t.id}
          value={t.id}
          className="relative flex flex-col gap-4"
        >
          <TableView
            data={t}
            label={label}
            selection={selection}
            status={status}
            viewState={states[t.id] ?? initialViewState(t)}
            onViewState={(change) =>
              setStates((old) => ({ ...old, [t.id]: change(old[t.id] ?? initialViewState(t)) }))
            }
            onOrderChange={onOrderChange}
            action={action}
          />
        </TabsContent>
      ))}
    </Tabs>
  )
}
