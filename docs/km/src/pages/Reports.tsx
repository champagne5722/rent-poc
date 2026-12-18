// 報告：散在各處的長報告與圖解集中成一張清單。只存標題，打開時即時嵌入原本的成品，不存副本。
import data from "@/reports.json"
import { ArrowUpRight, FolderOpen } from "lucide-react"
import { Button } from "@/components/ui/button"
import { LINKS } from "@/data"
import {
  Body, DetailLayout, DetailTitle, EmptyState, Explorer, LiveEmbed, PageChrome, Prop, Props, REPORT_STATUS, Section, StatusIcon, Tag,
  presetQuery, selectField, textField, type ListSchema, type SavedView,
} from "@/kit"

export type Report = { id: string; title: string; kind: string; date: string; status: string; about: string }
export const REPORTS = (data as { reports: Report[] }).reports
export const reportHref = (r: Report) => LINKS.reports?.[r.title]

const KINDS = Array.from(new Set(REPORTS.map((r) => r.kind)))
const STATUS_KEYS = ["現行", "舊版參考"]
const VIEWS: SavedView[] = [
  { id: "current", name: "現行", builtin: true, display: {}, query: presetQuery("status", ["現行"]) },
  { id: "all", name: "全部", builtin: true, display: {} },
]

export function ReportDetail({ r, full }: { r: Report; full?: boolean }) {
  const href = reportHref(r)
  return (
    <DetailLayout full={full} props={
      <Props>
        <Prop k="狀態"><span className="inline-flex items-center gap-1.5"><StatusIcon s={REPORT_STATUS[r.status]} />{r.status}</span></Prop>
        <Prop k="種類"><Tag>{r.kind}</Tag></Prop>
        <Prop k="最後更新"><span className="tabular-nums">{r.date}</span></Prop>
      </Props>
    }>
      <DetailTitle title={r.title} sub={r.about} />
      {r.status === "舊版參考" && <p className="text-sm text-muted-foreground">這份比較舊，可能和之後的決定不一致。以設計圖冊與決策紀錄為準。</p>}
      {href
        ? <div><Button asChild size="sm"><a href={href} target="_blank" rel="noopener">打開報告<ArrowUpRight /></a></Button></div>
        : <EmptyState title="這個版本沒有帶入報告的網址" desc="用成品清單依標題找。" />}
      {full && href && <Section title="報告內容（即時）"><LiveEmbed href={href} label={`打開「${r.title}」`} /></Section>}
    </DetailLayout>
  )
}

export function ReportPage({ id }: { id: string }) {
  const r = REPORTS.find((x) => x.id === id)
  if (!r) return <Body><EmptyState title={`找不到報告 ${id}`} /></Body>
  return <><PageChrome meta={`最後更新 ${r.date}`} /><Body><ReportDetail r={r} full /></Body></>
}

export function ReportsPage({ viewId, selected }: { viewId?: string; selected?: string }) {
  const count = (pred: (r: Report) => boolean) => REPORTS.filter(pred).length
  const schema: ListSchema<Report> = {
    scope: "reports", noun: "份報告", items: REPORTS, views: VIEWS, modes: ["list"],
    defaults: { mode: "list", group: "kind", order: "date", sub: false, empty: false, fields: ["status", "kind", "date"] },
    fields: { status: "狀態", kind: "種類", date: "最後更新" },
    groups: {
      kind: { label: "種類", keys: KINDS, keyOf: (r) => r.kind, icon: () => <FolderOpen className="size-3.5 text-muted-foreground" /> },
      status: { label: "狀態", keys: STATUS_KEYS, keyOf: (r) => r.status, icon: (k) => <StatusIcon s={REPORT_STATUS[k]} /> },
    },
    orders: {
      date: { label: "最後更新（新到舊）", cmp: (a, b) => b.date.localeCompare(a.date) },
      title: { label: "標題", cmp: (a, b) => a.title.localeCompare(b.title, "zh-Hant") },
    },
    filters: [
      selectField("status", "狀態", <StatusIcon s="Backlog" />, STATUS_KEYS.map((v) => ({ value: v, label: v, icon: <StatusIcon s={REPORT_STATUS[v]} />, count: count((r) => r.status === v) }))),
      selectField("kind", "種類", <FolderOpen className="size-3.5" />, KINDS.map((k) => ({ value: k, label: k, count: count((r) => r.kind === k) }))),
      textField("name", "標題或內容"),
    ],
    get: (r, k) => (k === "status" ? r.status : k === "kind" ? r.kind : `${r.title} ${r.about}`),
    id: (r) => r.id, code: () => "", status: (r) => REPORT_STATUS[r.status], title: (r) => r.title, desc: (r) => r.about,
    labels: (r, has, group) => (has("kind") && group !== "kind" ? <Tag>{r.kind}</Tag> : null),
    meta: (r, has) => (has("date") ? <span className="text-xs text-muted-foreground tabular-nums">{r.date}</span> : null),
    peek: { title: (r) => r.title, fullHref: (r) => `#report/${r.id}`, render: (r) => <ReportDetail r={r} /> },
  }
  return <><PageChrome desc="散在各處的長報告與圖解。預設只看現行的；2026-12-12 以前的列為舊版參考，以設計圖冊為準。" meta={`${REPORTS.length} 份`} /><Explorer s={schema} viewId={viewId} selected={selected} /></>
}
