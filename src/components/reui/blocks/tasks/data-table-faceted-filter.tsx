// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/tasks/components/data-table-faceted-filter.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   元件用官方工具裝進來的那一組（@/components/reui/official/ui）。
//   面板裡的 Command（cmdk）換成核取方塊的清單：專案沒有 cmdk 與 command 元件，這張票只新增 @tanstack/react-table，不改 ui/。
//   所以面板裡沒有搜尋選項的輸入框（CommandInput）與「No results found.」。勾選、每個選項的筆數、已選的標籤、清除篩選照原檔。
//   文字改中文；選了三項以上寫「已選 n 項」。按鈕多 data-facet 與 disabled，給渲染後量測與載入中、讀取失敗時停用。
import * as React from "react"
import { type Column, type RowData } from "@tanstack/react-table"
import { PlusCircle } from "lucide-react"

import { Badge } from "@/components/reui/official/ui/badge"
import { Button } from "@/components/reui/official/ui/button"
import { Checkbox } from "@/components/reui/official/ui/checkbox"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/reui/official/ui/popover"
import { Separator } from "@/components/reui/official/ui/separator"

import { type TasksTableFeatures } from "./data-table-features"

interface DataTableFacetedFilterProps<TData extends RowData, TValue> {
  column?: Column<TasksTableFeatures, TData, TValue>
  title?: string
  options: {
    label: string
    value: string
    icon?: React.ComponentType<{ className?: string }>
  }[]
  disabled?: boolean
}

export function DataTableFacetedFilter<TData extends RowData, TValue>({
  column,
  title,
  options,
  disabled,
}: DataTableFacetedFilterProps<TData, TValue>) {
  const [open, setOpen] = React.useState(false)
  const id = React.useId()
  const facets = column?.getFacetedUniqueValues()
  const selectedValues = new Set(column?.getFilterValue() as string[])

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild disabled={disabled}>
        <Button
          variant="outline"
          size="sm"
          className="h-8 border-dashed"
          data-facet={column?.id}
        >
          <PlusCircle aria-hidden />
          {title}
          {selectedValues?.size > 0 && (
            <>
              <Separator orientation="vertical" className="mx-2 h-4" />
              <Badge
                variant="secondary"
                className="rounded-sm px-1 font-normal lg:hidden"
              >
                {selectedValues.size}
              </Badge>
              <div className="hidden gap-1 lg:flex">
                {selectedValues.size > 2 ? (
                  <Badge
                    variant="secondary"
                    className="rounded-sm px-1 font-normal"
                  >
                    已選 {selectedValues.size} 項
                  </Badge>
                ) : (
                  options
                    .filter((option) => selectedValues.has(option.value))
                    .map((option) => (
                      <Badge
                        variant="secondary"
                        key={option.value}
                        className="rounded-sm px-1 font-normal"
                      >
                        {option.label}
                      </Badge>
                    ))
                )}
              </div>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        className="w-[200px] gap-0 p-1"
        align="start"
        aria-label={title}
      >
        <div role="group" aria-label={title}>
          {options.map((option, i) => {
            const isSelected = selectedValues.has(option.value)
            return (
              <label
                key={option.value}
                htmlFor={`${id}-${i}`}
                className="flex h-8 cursor-pointer items-center gap-2 rounded-md px-2 text-sm hover:bg-muted"
              >
                <Checkbox
                  id={`${id}-${i}`}
                  checked={isSelected}
                  onCheckedChange={() => {
                    if (isSelected) {
                      selectedValues.delete(option.value)
                    } else {
                      selectedValues.add(option.value)
                    }
                    const filterValues = Array.from(selectedValues)
                    column?.setFilterValue(
                      filterValues.length ? filterValues : undefined
                    )
                  }}
                />
                {option.icon && (
                  <option.icon className="size-4 text-muted-foreground" />
                )}
                <span className="min-w-0 flex-1 truncate">{option.label}</span>
                {facets?.get(option.value) && (
                  <span className="ml-auto flex size-4 items-center justify-center font-mono text-xs text-muted-foreground">
                    {facets.get(option.value)}
                  </span>
                )}
              </label>
            )
          })}
        </div>
        {selectedValues.size > 0 && (
          <>
            <Separator className="my-1" />
            <Button
              type="button"
              variant="ghost"
              className="w-full justify-center"
              onClick={() => {
                column?.setFilterValue(undefined)
                // 關掉面板，鍵盤的焦點才會回到篩選按鈕
                setOpen(false)
              }}
            >
              清除篩選
            </Button>
          </>
        )}
      </PopoverContent>
    </Popover>
  )
}
