"use client"

// 外框示範頁的內容（#1222）：一件案件的標題、合約內容與屬性。原檔 page.tsx 的內容區是三個灰色佔位塊，這裡換成真的內容，都用官方的元件。
// 載入中、讀取失敗、沒有資料三種狀態：內容換成骨架、Alert、Empty。
import { CircleAlert } from "lucide-react"

import type { ShellPreviewData } from "@/components/reui/showcase/ShellPreview"
import { Alert, AlertDescription } from "@/components/reui/official/ui/alert"
import { Button } from "@/components/reui/official/ui/button"
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
} from "@/components/reui/official/ui/card"
import {
  Empty,
  EmptyDescription,
  EmptyHeader,
} from "@/components/reui/official/ui/empty"
import { Skeleton } from "@/components/reui/official/ui/skeleton"

import { StatusTag } from "../tasks/status-tag"

function Facts({
  facts,
  loading,
}: {
  facts: ShellPreviewData["section"]["facts"]
  loading: boolean
}) {
  return (
    <dl className="flex flex-col gap-3">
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

function Section({ data }: { data: ShellPreviewData }) {
  if (data.state === "error")
    return (
      <Alert variant="destructive">
        <CircleAlert />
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

export function RecordContent({ data }: { data: ShellPreviewData }) {
  const loading = data.state === "loading"
  return (
    <>
      <div data-slot="page-heading" className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 flex-col gap-1">
          <div className="flex min-w-0 items-center gap-2">
            <h1 className="min-w-0 truncate text-2xl font-semibold tracking-tight">{data.record}</h1>
            <StatusTag status={data.status} />
          </div>
          <p className="text-muted-foreground">{data.owner}</p>
        </div>
        <Button disabled={data.action.disabled}>{data.action.label}</Button>
      </div>
      <div className="grid items-start gap-4 lg:grid-cols-3">
        <div data-slot="shell-content" aria-busy={loading || undefined} className="min-w-0 lg:col-span-2">
          <Section data={data} />
        </div>
        <aside data-slot="shell-aside" aria-label={data.aside.title} className="min-w-0">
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
    </>
  )
}
