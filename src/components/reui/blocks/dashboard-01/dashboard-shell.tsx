"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/dashboard/page.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 整頁的外框（#1222）：應用組合的 ReUI 版不在後台外框裡，自己就是官方 dashboard-01 的外框（AppShell 讓出位置，src/lib/design-system/official-shell.ts）。
// 這是官方範例圖（ui.shadcn.com 的 Dashboard）用的那一份，不是 registry 的 dashboard-01 block：block 的側欄是 inset（內容浮成圓角卡片），範例圖是貼齊的。
// 和原檔相同：SidebarProvider 的側欄寬 64 與頁首高 12 加 1px 底線（spacing 的倍數）、側欄 variant="sidebar"（和內容區之間只有一條線）、SidebarInset、SiteHeader。
// 和原檔不同的地方：
//   原檔的 style 改寫成同值的 Tailwind 屬性（專案禁止 inline style）。側欄寬加 !important：SidebarProvider 自己的行內樣式寫了 16rem，
//     原檔用 style 傳進去會蓋過它，class 不會。
//   頁首下面的內容區自己捲動（data-scroll-region="workspace"），頁首與側欄不跟著捲：和後台外框相同，視窗本身不捲動。
//     原檔是整個視窗捲動。換成內容區捲動，列表換頁後回到頂端、渲染後量測找捲動區都靠這個屬性。
//   根節點帶 data-ds、data-theme、data-template：主題檔（靛藍主色與狀態色）與渲染後量測靠它們。
//   data-official：官方範例原樣的頁。根字級 16px，字級、字重、尺寸、間距與中性色照官方（theme-official.css），主題檔的統一尺寸不套（theme-reui.css）。
//   連結的字色跟著外層（[&_a:not([data-slot=button])]:text-inherit）：後台的 antd 全域樣式把 <a> 染成主色，原檔的選單項目是一般字色。
//     做成按鈕的連結（主要動作）不跟：它的字色由按鈕的變體決定。
//   側欄的 collapsible 維持 offcanvas（原檔是 none）：桌面看起來相同，手機寬度時側欄收成抽屜，內容才放得下。
import ReuiRoot from "@/components/reui/ReuiRoot"
import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import { SidebarInset, SidebarProvider } from "@/components/reui/ui/sidebar"

import { AppSidebar, type AppSidebarData } from "./app-sidebar"
import { type AccountActions } from "./nav-user"
import { SiteHeader } from "./site-header"

export function DashboardShell({
  sidebar,
  title,
  template,
  actions,
  children,
}: {
  sidebar: AppSidebarData
  /** 頁首的標題。 */
  title: string
  /** 渲染後量測用的版型名稱（data-template）。 */
  template: "shell" | "list"
  /** 頁首右端的動作。 */
  actions?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" data-template={template} className="[&_a:not([data-slot=button])]:text-inherit">
      <SidebarProvider className="h-svh overflow-hidden [--header-height:calc(var(--spacing)*12+1px)] [--sidebar-width:calc(var(--spacing)*64)]!">
        <AppSidebar variant="sidebar" data={sidebar} />
        <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
          <SiteHeader title={title}>{actions}</SiteHeader>
          <div
            role="region"
            aria-label={title}
            // 捲動區是這條規則的例外：會捲動的區域必須能用鍵盤聚焦（axe 的 scrollable-region-focusable）
            // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
            tabIndex={0}
            data-scroll-region="workspace"
            className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
          >
            <div className="flex min-h-full flex-col">{children}</div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </ReuiRoot>
  )
}

const DEFAULT_USER = { name: "", org: "" }
/** 第一組選單的標題（原檔的「Home」）。 */
const TOP_GROUP_LABEL = "首頁"

/** 外框示範的資料（ShellPreviewData）換成側欄要的形狀。選單項目沒有網址時連回首頁。 */
export function sidebarFromPreview(data: ShellPreviewData, account?: AccountActions): AppSidebarData {
  const withHref = (item: { key: string; label: string; href?: string }) => ({ ...item, href: item.href ?? "/" })
  return {
    org: data.org,
    topLabel: TOP_GROUP_LABEL,
    menu: {
      top: data.menu.top.map(withHref),
      groups: data.menu.groups.map((group) => ({ title: group.title, items: group.items.map(withHref) })),
      bottom: data.menu.bottom.map(withHref),
    },
    settingsLabel: data.settingsLabel,
    selected: data.selected,
    user: data.user ?? DEFAULT_USER,
    account,
  }
}
