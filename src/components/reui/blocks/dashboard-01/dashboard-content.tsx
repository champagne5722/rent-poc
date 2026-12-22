"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/bases/radix/blocks/dashboard-01/page.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）。內容區的間距（@container/main、py-4 md:py-6、gap-4 md:gap-6、px-4 lg:px-6）照原檔：
//   這個檔只放內容區；外框（SidebarProvider、側欄、SidebarInset、頁首）在 dashboard-shell.tsx，是整頁真正的外框。
//   不放統計卡（SectionCards）與圖表（ChartAreaInteractive）。內容區改成一件案件的內容（合約的四個欄位），右邊加資訊欄（屬性），兩者都用官方的 Card。
//   載入中、讀取失敗、沒有資料三種狀態：內容換成骨架、Alert、Empty。
import { CircleAlert } from "lucide-react"

import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import { StatusBadge } from "@/components/reui/patterns/ListRow"
import { Alert, AlertDescription } from "@/components/reui/ui/alert"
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
import { Skeleton } from "@/components/reui/ui/skeleton"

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

/** 外框示範頁的內容：一件案件的內容與右側資訊欄。外框（側欄與頁首）在 dashboard-shell.tsx。 */
export function DashboardContent({ data }: { data: ShellPreviewData }) {
  const loading = data.state === "loading"
  return (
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
  )
}
