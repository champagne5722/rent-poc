"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/bases/radix/blocks/dashboard-01/page.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 整頁的外框（#1222）：應用組合的 ReUI 版不在後台外框裡，自己就是官方 dashboard-01 的外框（AppShell 讓出位置，src/lib/design-system/official-shell.ts）。
// 和原檔相同：SidebarProvider 的側欄寬 72 與頁首高 12（spacing 的倍數）、inset 側欄、SidebarInset、SiteHeader。
// 和原檔不同的地方：
//   原檔的 style 改寫成同值的 Tailwind 屬性（專案禁止 inline style）。側欄寬加 !important：SidebarProvider 自己的行內樣式寫了 16rem，
//     原檔用 style 傳進去會蓋過它，class 不會；而且後台的根字級是 14px，16rem 只有 224px。
//   頁首下面的內容區自己捲動（data-scroll-region="workspace"），頁首與側欄不跟著捲：和後台外框相同，視窗本身不捲動。
//     原檔是整個視窗捲動。換成內容區捲動，列表換頁後回到頂端、渲染後量測找捲動區都靠這個屬性。
//   根節點帶 data-ds、data-theme、data-template：主題檔（靛藍主色與 ReUI 尺寸）與渲染後量測靠它們。
//   data-official：官方範例原樣的頁。主題檔對表格列高與內距、輸入框高度的統一值不套在這裡，照官方元件（theme-reui.css）。
//   連結的字色跟著外層（[&_a:not([data-slot=button])]:text-inherit）：後台的 antd 全域樣式把 <a> 染成主色，原檔的選單項目是一般字色。
//     做成按鈕的連結（主要動作）不跟：它的字色由按鈕的變體決定。
//   footer 是展示站專用的列（回設計系統、尺寸切換、勾選方式切換），放在內容的最下面，不佔頁首。
import ReuiRoot from "@/components/reui/ReuiRoot"
import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import { SidebarInset, SidebarProvider } from "@/components/reui/ui/sidebar"

import { AppSidebar, type AppSidebarData } from "./app-sidebar"
import { SiteHeader } from "./site-header"

export function DashboardShell({
  sidebar,
  title,
  template,
  actions,
  footer,
  children,
}: {
  sidebar: AppSidebarData
  /** 頁首的標題。 */
  title: string
  /** 渲染後量測用的版型名稱（data-template）。 */
  template: "shell" | "list"
  /** 頁首右端的動作。 */
  actions?: React.ReactNode
  footer?: React.ReactNode
  children: React.ReactNode
}) {
  return (
    <ReuiRoot data-ds="linear" data-theme="reui" data-official="" data-template={template} className="[&_a:not([data-slot=button])]:text-inherit">
      <SidebarProvider className="h-svh overflow-hidden [--header-height:calc(var(--spacing)*12)] [--sidebar-width:calc(var(--spacing)*72)]!">
        <AppSidebar variant="inset" data={sidebar} />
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
            {/* 內層至少一個捲動區高：內容短時展示站的列貼在底部；內容長時跟著內容往下長，不壓縮表格 */}
            <div className="flex min-h-full flex-col">
              {children}
              {footer}
            </div>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </ReuiRoot>
  )
}

const DEFAULT_USER = { name: "", org: "" }

/** 外框示範的資料（ShellPreviewData）換成側欄要的形狀。選單項目沒有網址時連回首頁。 */
export function sidebarFromPreview(data: ShellPreviewData): AppSidebarData {
  const withHref = (item: { key: string; label: string; href?: string }) => ({ ...item, href: item.href ?? "/" })
  return {
    org: data.org,
    menu: {
      top: data.menu.top.map(withHref),
      groups: data.menu.groups.map((group) => ({ title: group.title, items: group.items.map(withHref) })),
      bottom: data.menu.bottom.map(withHref),
    },
    settingsLabel: data.settingsLabel,
    selected: data.selected,
    user: data.user ?? DEFAULT_USER,
  }
}
