// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/dashboard/components/site-header.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   import 改指 @/components/reui/ui。
//   標題從參數來（原檔寫死「Documents」）；右端多一個主要動作（children），用 ml-auto 推到右邊。
//   header 多 data-slot="shell-header"，給渲染後量測找到這一列。頁首在捲動區外面，不用原檔的 sticky 與半透明底。
//   桌面照原檔沒有側欄開關。手機寬度，或側欄被快速鍵（Ctrl 或 Command 加 B）收起時，才在標題左邊顯示開關與分隔線，不然叫不回側欄。
//   分隔線多 data-vertical:self-auto：專案的 Separator（radix-nova）寫了 self-stretch，h-4 的線會貼在頁首上緣。
//   側欄開關不用元件庫的 SidebarTrigger：它的隱藏文字寫死英文「Toggle Sidebar」，基礎元件不改寫。
//     改成同樣外觀與 data-slot 的按鈕，名稱是中文（做法同 src/components/shell/SidebarToggle.tsx）。
"use client"

import { PanelLeftIcon } from "lucide-react"

import { Button } from "@/components/reui/ui/button"
import { Separator } from "@/components/reui/ui/separator"
import { useSidebar } from "@/components/reui/ui/sidebar"

export function SiteHeader({
  title,
  children,
}: {
  title: string
  children?: React.ReactNode
}) {
  const { toggleSidebar, isMobile, state } = useSidebar()
  const showTrigger = isMobile || state === "collapsed"
  // 桌面：側欄打開後開關會消失，鍵盤焦點移到側欄的第一個項目，不掉回頁面開頭
  function showSidebar() {
    toggleSidebar()
    if (!isMobile) document.querySelector<HTMLElement>('[data-slot="sidebar-container"] [data-slot="sidebar-menu-button"]')?.focus()
  }
  return (
    <header
      data-slot="shell-header"
      className="flex h-(--header-height) shrink-0 items-center gap-2 border-b transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-(--header-height)"
    >
      <div className="flex w-full items-center gap-1 px-4 lg:gap-2 lg:px-6">
        {showTrigger && (
          <>
            <Button
              type="button"
              data-sidebar="trigger"
              data-slot="sidebar-trigger"
              variant="ghost"
              size="icon-sm"
              className="-ml-1"
              aria-label="收合或展開側欄"
              onClick={showSidebar}
            >
              <PanelLeftIcon aria-hidden />
            </Button>
            <Separator
              orientation="vertical"
              className="mx-2 data-[orientation=vertical]:h-4 data-vertical:self-auto"
            />
          </>
        )}
        <h1 className="min-w-0 truncate text-base font-medium">{title}</h1>
        {children && <div className="ml-auto flex shrink-0 items-center gap-2">{children}</div>}
      </div>
    </header>
  )
}
