// 圖的頁：區塊（與待畫的圖）的列表、圖的詳情（側邊面板與完整頁共用）。
import { useState } from "react"
import { ArrowUpRight, BookOpen, CircleDashed, Maximize2, Minimize2, Shapes } from "lucide-react"
import { Button } from "@/components/ui/button"
import { atlasHref, sections, type Page } from "@/data"
import { DiagramFeatures } from "@/pages/Features"
import {
  Body, DIAGRAM_STATUS, DetailLayout, DetailTitle, EmptyState, Explorer, LiveEmbed, PageChrome, Prop, Props, Section, StatusIcon, Tag,
  presetQuery, selectField, textField, type ListSchema, type SavedView,
} from "@/kit"

const DiagramStatus = ({ p }: { p: Page }) => <StatusIcon s={DIAGRAM_STATUS[p.status]} />

/* ---------- 詳情 ---------- */

export function DiagramDetail({ p, full }: { p: Page; full?: boolean }) {
  const [zoom, setZoom] = useState(false)
  const s = sections.find((x) => x.id === p.section)!
  const href = p.code ? atlasHref(p.id) : undefined
  const image = (
    <Section title={`圖 ${p.code ?? ""}`} action={full && <Button variant="ghost" size="sm" onClick={() => setZoom(!zoom)}>{zoom ? <Minimize2 /> : <Maximize2 />}{zoom ? "縮回" : "放大"}</Button>}>
      <div className={`rounded-xl border bg-white p-2 ${zoom ? "overflow-x-auto" : ""}`}>
        <img src={p.img} alt={`${p.code}：${p.title}`} className={zoom ? "max-w-none" : "w-full"} loading="lazy" />
      </div>
    </Section>
  )
  return (
    <DetailLayout full={full} props={
      <Props>
        <Prop k="狀態"><span className="inline-flex items-center gap-1.5"><DiagramStatus p={p} />{p.status}</span></Prop>
        {p.date && <Prop k="定案日"><span className="tabular-nums">{p.date}</span></Prop>}
        <Prop k="區塊"><a href={`#${s.id}`} className="hover:underline">{s.no}. {s.name}</a></Prop>
        {p.cat && <Prop k="圖冊分類"><Tag>{p.cat}</Tag></Prop>}
        <Prop k="圖種"><Tag>{p.type}</Tag></Prop>
        {p.code && <Prop k="圖冊編號"><span className="font-mono text-xs">{p.code}</span></Prop>}
        {p.code && <DiagramFeatures code={p.code} />}
        {p.basis && <Prop k="依據"><span className="text-xs leading-relaxed text-muted-foreground">{p.basis}</span></Prop>}
      </Props>
    }>
      <DetailTitle title={p.name} sub={p.status === "定案" ? `回答的問題：${p.question}` : p.intro} />
      {href && (
        <div className="flex flex-wrap items-center gap-2">
          <Button asChild size="sm"><a href={href} target="_blank" rel="noopener"><BookOpen />在圖冊看這一段<ArrowUpRight /></a></Button>
          <span className="text-xs text-muted-foreground">圖冊是正本，說明與圖以圖冊為準。</span>
        </div>
      )}
      {full && href ? (
        <Section title="圖冊的這一段（即時）">
          <LiveEmbed href={href} label={`打開圖冊的 ${p.code}`} fallback={p.img && image} />
        </Section>
      ) : p.img ? image : (
        <EmptyState title="這張圖還沒畫" desc="確認架構後，用 diagram-design skill 畫，畫好先給你確認，才放進圖冊。" />
      )}
    </DetailLayout>
  )
}

export function DiagramPage({ p }: { p: Page }) {
  return <><PageChrome meta={p.date ? `定案於 ${p.date}` : "待畫"} /><Body><DiagramDetail p={p} full /></Body></>
}

/* ---------- 列表：用共用的 Explorer，這裡只定義圖長什麼樣 ---------- */

const STATUS_KEYS = ["定案", "待畫"]
const SECTION_VIEWS: SavedView[] = [
  { id: "all", name: "全部", builtin: true, display: {} },
  { id: "done", name: "定案", builtin: true, display: {}, query: presetQuery("status", ["定案"]) },
  { id: "todo", name: "待畫", builtin: true, display: {}, query: presetQuery("status", ["待畫"]) },
]
const GAP_VIEWS: SavedView[] = [{ id: "all", name: "全部", builtin: true, display: {} }]

function Thumb({ p }: { p: Page }) {
  return p.img
    ? <img src={p.img} alt="" loading="lazy" className="size-full object-contain p-2 transition-transform group-hover:scale-[1.02]" />
    : <div className="grid size-full place-items-center bg-muted text-sm text-muted-foreground"><span className="flex items-center gap-2"><CircleDashed className="size-4" />{p.type}，還沒畫</span></div>
}

/** 六區與待畫的圖。網址是 #<區>/<視角>/<圖>。 */
export function DiagramList({ desc, items, scope, viewId, selected }: { desc: string; items: Page[]; scope: string; viewId?: string; selected?: string }) {
  const types = Array.from(new Set(items.map((p) => p.type)))
  const count = (pred: (p: Page) => boolean) => items.filter(pred).length
  const schema: ListSchema<Page> = {
    scope, noun: "張圖", items, views: scope === "gaps" ? GAP_VIEWS : SECTION_VIEWS, modes: ["list", "gallery"],
    defaults: { mode: "gallery", group: "none", order: "code", sub: false, empty: false, fields: ["id", "status", "type", "date"], size: "m" },
    fields: { id: "編號", status: "狀態", type: "圖種", date: "定案日" },
    groups: {
      status: { label: "狀態", keys: STATUS_KEYS, keyOf: (p) => p.status, icon: (k) => <StatusIcon s={DIAGRAM_STATUS[k]} /> },
      type: { label: "圖種", keys: types, keyOf: (p) => p.type, icon: () => <Shapes className="size-3.5 text-muted-foreground" /> },
    },
    orders: {
      code: { label: "編號", cmp: (a, b) => (a.code ? 0 : 1) - (b.code ? 0 : 1) || (a.code ?? a.name).localeCompare(b.code ?? b.name) },
      name: { label: "名稱", cmp: (a, b) => a.name.localeCompare(b.name, "zh-Hant") },
      date: { label: "定案日（新到舊）", cmp: (a, b) => (b.date ?? "").localeCompare(a.date ?? "") },
    },
    filters: [
      selectField("status", "狀態", <StatusIcon s="Backlog" />, STATUS_KEYS.map((v) => ({ value: v, label: v, icon: <StatusIcon s={DIAGRAM_STATUS[v]} />, count: count((p) => p.status === v) }))),
      selectField("type", "圖種", <Shapes className="size-3.5" />, types.map((t) => ({ value: t, label: t, count: count((p) => p.type === t) }))),
      textField("name", "名稱或編號"),
    ],
    get: (p, k) => (k === "status" ? p.status : k === "type" ? p.type : `${p.code ?? ""} ${p.name} ${p.question} ${p.basis ?? ""}`),
    id: (p) => p.id, code: (p) => p.code ?? "新圖", status: (p) => DIAGRAM_STATUS[p.status], title: (p) => p.name, desc: (p) => p.intro,
    labels: (p, has, group) => (has("type") && group !== "type" ? <Tag>{p.type}</Tag> : null),
    meta: (p, has) => (has("date") && p.date ? <span className="text-xs text-muted-foreground tabular-nums">{p.date}</span> : null),
    thumb: (p) => <Thumb p={p} />,
    peek: { title: (p) => p.name, fullHref: (p) => `#${p.id}`, render: (p) => <DiagramDetail p={p} /> },
  }
  return <><PageChrome desc={desc} meta={`${items.length} 張圖`} /><Explorer s={schema} viewId={viewId} selected={selected} /></>
}
