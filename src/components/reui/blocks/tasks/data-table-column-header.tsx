// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/tasks/components/data-table-column-header.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   元件用官方工具裝進來的那一組（@/components/reui/official/ui）。
//   文字改中文。拿掉選單裡的「Hide」：隱藏欄位要靠 Tasks 的 View 選單叫回來，這一頁沒有那個選單。
//   排序的箭頭只看第一順序（getSortIndex() === 0）：應收款項的第二順序（到期日）一直在，欄名旁不顯示箭頭。
//   多一個 align：金額欄的名稱靠右，-ml-3 改成 -mr-3，圖示放在字的左邊，欄名的右緣才和數字對齊。
import { type Column, type RowData } from "@tanstack/react-table"
import { ArrowDown, ArrowUp, ChevronsUpDown } from "lucide-react"

import { Button } from "@/components/reui/official/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/reui/official/ui/dropdown-menu"
import { cn } from "@/lib/utils"

import { type TasksTableFeatures } from "./data-table-features"

interface DataTableColumnHeaderProps<TData extends RowData, TValue>
  extends React.HTMLAttributes<HTMLDivElement> {
  column: Column<TasksTableFeatures, TData, TValue>
  title: string
  align?: "start" | "end"
  disabled?: boolean
}

/** 這一欄是不是第一順序、方向是哪一邊。 */
export function primarySort<TData extends RowData, TValue>(
  column: Column<TasksTableFeatures, TData, TValue>
): "asc" | "desc" | false {
  return column.getSortIndex() === 0 ? column.getIsSorted() : false
}

export function DataTableColumnHeader<TData extends RowData, TValue>({
  column,
  title,
  className,
  align = "start",
  disabled,
}: DataTableColumnHeaderProps<TData, TValue>) {
  if (!column.getCanSort()) {
    return <div className={cn(className)}>{title}</div>
  }
  const sorted = primarySort(column)

  return (
    <div
      className={cn(
        "flex items-center gap-2",
        align === "end" && "justify-end",
        className
      )}
    >
      <DropdownMenu>
        <DropdownMenuTrigger asChild disabled={disabled}>
          <Button
            variant="ghost"
            size="sm"
            className={cn(
              "h-8 data-[state=open]:bg-accent",
              align === "end" ? "-mr-3 flex-row-reverse" : "-ml-3"
            )}
          >
            <span>{title}</span>
            {sorted === "desc" ? (
              <ArrowDown aria-hidden />
            ) : sorted === "asc" ? (
              <ArrowUp aria-hidden />
            ) : (
              <ChevronsUpDown aria-hidden />
            )}
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align={align === "end" ? "end" : "start"}>
          <DropdownMenuItem onClick={() => column.toggleSorting(false)}>
            <ArrowUp aria-hidden />
            由小到大
          </DropdownMenuItem>
          <DropdownMenuItem onClick={() => column.toggleSorting(true)}>
            <ArrowDown aria-hidden />
            由大到小
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
