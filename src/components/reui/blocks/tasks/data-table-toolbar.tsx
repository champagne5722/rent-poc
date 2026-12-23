"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/tasks/components/data-table-toolbar.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   元件用官方工具裝進來的那一組（@/components/reui/official/ui）。
//   搜尋框與篩選從參數來（search、facets），不寫死 title、status、priority。搜尋框多 aria-label、name 與 type="search"。
//   右邊的 View 保留，改叫「顯示欄位」。Add Task 換成傳進來的主要動作（action），位置照原檔：工具列右端、「顯示欄位」的右邊。
//   Reset 改叫「清除篩選」，也清掉搜尋；清除後焦點移到搜尋框（按鈕會消失，鍵盤才不會迷路）。
//   外層多 data-slot="filter-bar"、role="group" 與 aria-label，給報讀器與渲染後量測找到這一列。
//   視窗窄時換行（原檔在手機寬度整頁改放圖片）：兩組控制項放不下一列時，右邊那組移到下一列，不超出表格的右緣。
//   disabled：資料載入中或讀取失敗時，搜尋與篩選停用。
import * as React from "react"
import { type ReactTable, type RowData } from "@tanstack/react-table"
import { X } from "lucide-react"

import { Button } from "@/components/reui/official/ui/button"
import { Input } from "@/components/reui/official/ui/input"

import { DataTableFacetedFilter } from "./data-table-faceted-filter"
import { type TasksTableFeatures } from "./data-table-features"
import { DataTableViewOptions } from "./data-table-view-options"

interface DataTableToolbarProps<TData extends RowData> {
  table: ReactTable<TasksTableFeatures, TData>
  label: string
  /** 搜尋套在哪一欄的篩選上（那一欄的 filterFn 決定查哪些字）。 */
  search: { column: string; label: string; placeholder: string }
  facets: readonly { column: string; title: string; options: readonly string[] }[]
  disabled?: boolean
  /** 工具列右端的主要動作（原檔的 Add Task，size="sm"）。 */
  action?: React.ReactNode
}

export function DataTableToolbar<TData extends RowData>({
  table,
  label,
  search,
  facets,
  disabled,
  action,
}: DataTableToolbarProps<TData>) {
  const searchRef = React.useRef<HTMLInputElement>(null)
  const isFiltered = table.state.columnFilters.length > 0

  return (
    <div
      data-slot="filter-bar"
      role="group"
      aria-label={label}
      className="flex flex-wrap items-center justify-between gap-2"
    >
      <div className="flex flex-auto flex-wrap items-center gap-2">
        <Input
          ref={searchRef}
          type="search"
          name="search"
          aria-label={search.label}
          placeholder={search.placeholder}
          autoComplete="off"
          disabled={disabled}
          value={(table.getColumn(search.column)?.getFilterValue() as string) ?? ""}
          onChange={(event) =>
            table.getColumn(search.column)?.setFilterValue(event.target.value)
          }
          className="h-8 w-[150px] lg:w-[250px]"
        />
        {facets.map(
          (facet) =>
            table.getColumn(facet.column) && (
              <DataTableFacetedFilter
                key={facet.column}
                column={table.getColumn(facet.column)}
                title={facet.title}
                options={facet.options.map((option) => ({
                  label: option,
                  value: option,
                }))}
                disabled={disabled}
              />
            )
        )}
        {isFiltered && !disabled && (
          <Button
            variant="ghost"
            size="sm"
            onClick={() => {
              table.resetColumnFilters()
              searchRef.current?.focus()
            }}
          >
            清除篩選
            <X aria-hidden />
          </Button>
        )}
      </div>
      <div className="ml-auto flex items-center gap-2">
        <DataTableViewOptions table={table} disabled={disabled} />
        {action}
      </div>
    </div>
  )
}
