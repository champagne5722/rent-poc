"use client"

// 官方 sidebar-07 的 page.tsx（官方工具裝這個 block 時附的整頁範例），結構與類別照原檔：SidebarProvider、側欄、SidebarInset、頁首、內容區（p-4 pt-0）。
// 應用組合的 ReUI 版（#1222）不在後台外框裡，自己就是整頁的外框（AppShell 讓出位置，src/lib/design-system/official-shell.ts）。
// 和原檔不同：
//   頁首下面的內容區自己捲動（data-scroll-region="workspace"），頁首與側欄不跟著捲，和後台外框相同。原檔是整個視窗捲動。
//   根節點帶 data-ds、data-theme、data-template、data-official：主題檔與渲染後量測靠它們。data-official 的頁用官方設定的顏色、字型與根字級（theme-official.css）。
//   側欄開關的名稱改中文；麵包屑的內容從參數來。
import ReuiRoot from "@/components/reui/ReuiRoot"
import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from "@/components/reui/official/ui/breadcrumb"
import { Separator } from "@/components/reui/official/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/reui/official/ui/sidebar"
import { TooltipProvider } from "@/components/reui/official/ui/tooltip"
import Link from "next/link"

import { AppSidebar, type AppSidebarData } from "./app-sidebar"
import { type AccountActions } from "./nav-user"
import { BRAND_NAME } from "@/components/shell/AdminSidebar"

export function PageShell({
  sidebar,
  parent,
  title,
  template,
  children,
}: {
  sidebar: AppSidebarData
  /** 麵包屑的上一層。 */
  parent: { label: string; href: string }
  /** 麵包屑的最後一段：目前這一頁。 */
  title: string
  /** 渲染後量測用的版型名稱（data-template）。 */
  template: "shell" | "list" | "detail" | "form"
  children: React.ReactNode
}) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" data-template={template}>
      <TooltipProvider>
        <SidebarProvider className="h-svh overflow-hidden">
          <AppSidebar data={sidebar} />
          <SidebarInset className="min-w-0 overflow-hidden">
            <header
              data-slot="shell-header"
              className="flex h-16 shrink-0 items-center gap-2 transition-[width,height] ease-linear group-has-data-[collapsible=icon]/sidebar-wrapper:h-12"
            >
              <div className="flex items-center gap-2 px-4">
                <SidebarTrigger className="-ml-1" aria-label="收合或展開側欄" />
                <Separator
                  orientation="vertical"
                  className="mr-2 data-vertical:h-4 data-vertical:self-auto"
                />
                <Breadcrumb aria-label="目前位置">
                  <BreadcrumbList>
                    <BreadcrumbItem className="hidden md:block">
                      <BreadcrumbLink asChild>
                        <Link href={parent.href} prefetch={false}>
                          {parent.label}
                        </Link>
                      </BreadcrumbLink>
                    </BreadcrumbItem>
                    <BreadcrumbSeparator className="hidden md:block" />
                    <BreadcrumbItem>
                      <BreadcrumbPage>{title}</BreadcrumbPage>
                    </BreadcrumbItem>
                  </BreadcrumbList>
                </Breadcrumb>
              </div>
            </header>
            <div
              role="region"
              aria-label={title}
              // 捲動區是這條規則的例外：會捲動的區域必須能用鍵盤聚焦（axe 的 scrollable-region-focusable）
              // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
              tabIndex={0}
              data-scroll-region="workspace"
              className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
            >
              <div className="flex min-h-full flex-1 flex-col gap-4 p-4 pt-0">{children}</div>
            </div>
          </SidebarInset>
        </SidebarProvider>
      </TooltipProvider>
    </ReuiRoot>
  )
}

/** 第一組選單的標題，也是麵包屑的第一層。 */
export const HOME = { label: "首頁", href: "/" }
/** 組織名稱下面的一行：產品名稱，和後台側欄同一個常數（components/shell/AdminSidebar.tsx 的 BRAND_NAME），不另寫字面值。 */
const PRODUCT = BRAND_NAME

/** 外框示範的資料（ShellPreviewData）換成側欄要的形狀。選單項目沒有網址時連回首頁。 */
export function sidebarFromPreview(data: ShellPreviewData, account?: AccountActions): AppSidebarData {
  const withHref = (item: { key: string; label: string; href?: string }) => ({ ...item, href: item.href ?? HOME.href })
  return {
    org: data.org,
    product: PRODUCT,
    menu: {
      groups: [{ title: HOME.label, items: data.menu.top }, ...data.menu.groups].map((group) => ({
        title: group.title,
        items: group.items.map(withHref),
      })),
      settings: data.menu.bottom.map(withHref),
    },
    settingsLabel: data.settingsLabel,
    selected: data.selected,
    user: data.user ?? { name: "", org: "" },
    account,
  }
}

/** 沒有權限時的側欄：不列出任何資料。 */
export const EMPTY_SIDEBAR: AppSidebarData = {
  org: "",
  product: PRODUCT,
  menu: { groups: [], settings: [] },
  settingsLabel: "",
  selected: "",
  user: { name: "", org: "" },
}
