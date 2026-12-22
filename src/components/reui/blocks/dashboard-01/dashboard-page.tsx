"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/bases/radix/blocks/dashboard-01/page.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）。SidebarProvider 的兩個寬高、inset 側欄、SidebarInset、SiteHeader 與內容區的間距照原檔：
//   原檔是一整頁；這裡放在設計系統展示站的頁面裡當示範，所以外面包一個固定高度、不能操作（inert）的方塊。
//     側欄的容器原本是 fixed 並佔滿視窗高（h-svh），改成 absolute 與 h-full，貼在方塊裡；方塊用 relative 當定位的基準。
//     原檔的 style 改寫成同值的 Tailwind 屬性（專案禁止 inline style）。
//     SidebarProvider 用固定的 open：示範不能操作，展開與收合是兩個示範。收合照原檔是 offcanvas，整條側欄移出畫面。
//   不放統計卡（SectionCards）與圖表（ChartAreaInteractive）。內容區改成一件案件的內容（合約的四個欄位），右邊加資訊欄（屬性），兩者都用官方的 Card。
//   頁首的標題與主要動作從參數來。
//   連結的字色跟著外層（[&_a]:text-inherit）：後台的 antd 全域樣式把 <a> 染成主色，原檔的選單項目是一般字色。
//   載入中、讀取失敗、沒有資料三種狀態：內容換成骨架、Alert、Empty，主要動作在載入中與讀取失敗時停用。
import { CircleAlert } from "lucide-react"

import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import { StatusBadge } from "@/components/reui/patterns/ListRow"
import { Alert, AlertDescription } from "@/components/reui/ui/alert"
import { Button } from "@/components/reui/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/reui/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@/components/reui/ui/empty"
import { SidebarInset, SidebarProvider } from "@/components/reui/ui/sidebar"
import { Skeleton } from "@/components/reui/ui/skeleton"

import { AppSidebar } from "./app-sidebar"
import { SiteHeader } from "./site-header"

const DEFAULT_USER = { name: "", org: "" }

function Facts({
  facts,
  loading,
}: {
  facts: ShellPreviewData["section"]["facts"]
  loading: boolean
}) {
  return (
    <dl className="flex flex-col gap-3 text-sm">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-w-0 items-center justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 truncate tabular-nums">
            {loading ? <Skeleton className="h-4 w-24" /> : fact.value}
          </dd>
        </div>
      ))}
    </dl>
  )
}

function Content({ data }: { data: ShellPreviewData }) {
  if (data.state === "error")
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden />
        <AlertDescription>{data.stateText}</AlertDescription>
      </Alert>
    )
  if (data.state === "empty")
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>{data.stateText}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    )
  return (
    <Card>
      <CardHeader>
        <CardTitle>{data.section.title}</CardTitle>
      </CardHeader>
      <CardContent>
        <Facts facts={data.section.facts} loading={data.state === "loading"} />
      </CardContent>
    </Card>
  )
}

export function DashboardPage({ data }: { data: ShellPreviewData }) {
  const loading = data.state === "loading"
  return (
    <div
      inert
      data-slot="specimen"
      data-specimen="shell"
      data-state={data.collapsed ? "collapsed" : "expanded"}
      className="h-200 overflow-hidden rounded-(--radius-surface) border [&_a]:text-inherit"
    >
      <SidebarProvider
        open={!data.collapsed}
        onOpenChange={() => undefined}
        className="relative h-full min-h-0 [--header-height:calc(var(--spacing)*12)] [--sidebar-width:calc(var(--spacing)*72)]"
      >
        <AppSidebar
          variant="inset"
          className="absolute h-full"
          data={{
            org: data.org,
            menu: {
              top: data.menu.top.map((item) => ({ ...item, href: item.href ?? "/" })),
              groups: data.menu.groups.map((group) => ({
                title: group.title,
                items: group.items.map((item) => ({ ...item, href: item.href ?? "/" })),
              })),
              bottom: data.menu.bottom.map((item) => ({ ...item, href: item.href ?? "/" })),
            },
            settingsLabel: data.settingsLabel,
            selected: data.selected,
            user: data.user ?? DEFAULT_USER,
          }}
        />
        <SidebarInset className="min-w-0 overflow-hidden">
          <SiteHeader title={data.record}>
            <Button disabled={data.action.disabled}>{data.action.label}</Button>
          </SiteHeader>
          <div className="flex min-h-0 flex-1">
            <div data-slot="shell-content" aria-busy={loading || undefined} className="flex min-w-0 flex-1 flex-col">
              <div className="@container/main flex flex-1 flex-col gap-2">
                <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
                  <div className="flex min-w-0 items-center gap-3 px-4 lg:px-6">
                    <p className="min-w-0 truncate text-sm text-muted-foreground">{data.owner}</p>
                    <StatusBadge status={data.status} />
                  </div>
                  <div className="px-4 lg:px-6">
                    <Content data={data} />
                  </div>
                </div>
              </div>
            </div>
            {/* 右側資訊欄：官方的 Card，外距與內容區相同（lg:px-6、py-4 md:py-6） */}
            <aside
              data-slot="shell-aside"
              aria-label={data.aside.title}
              className="w-(--aside-width) shrink-0 py-4 pr-4 md:py-6 lg:pr-6"
            >
              <Card>
                <CardHeader>
                  <CardTitle>{data.aside.title}</CardTitle>
                </CardHeader>
                <CardContent>
                  <Facts facts={data.aside.facts} loading={loading} />
                </CardContent>
              </Card>
            </aside>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </div>
  )
}
