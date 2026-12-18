// 功能相關的頁：需求頁（列表規格在 kit/explorer.tsx）與功能詳情。
import trace from "@/trace.json"
import { useMemo } from "react"
import { ArrowUpRight, FileText, Flag, Image as ImageIcon, RefreshCw, Target, Ticket } from "lucide-react"
import { Button } from "@/components/ui/button"
import { pages } from "@/data"
import { PROGRESS_URL, useSheet } from "@/sheet"
import {
  Body, DetailLayout, DetailTitle, EmptyState, Explorer, Fraction, GH, GOAL_NOTE, GOAL_TONE, Kpi, KpiRow, Meter, PHASE_TONE, PageChrome, Prop, Props,
  STATUS_ORDER, Section, StatusIcon, Tag, selectField, statusLabel, textField, type ListSchema, type SavedView, type StatusKey,
} from "@/kit"

type F = { id: string; goal: string; name: string; phase: string; specs: { name: string; issue: number | null }[]; maps: number[]; diagrams: string[]; adrs: string[] }
const T = trace as { features: F[]; adrs: Record<string, { file: string; title: string }> }
const adrUrl = (n: string) => `${GH}/blob/dev/docs/adr/${T.adrs[n].file}`
const GOALS = Array.from(new Set(T.features.map((f) => f.goal)))
const PHASES = ["Phase 1", "Phase 2"]

export const featureById = (id: string) => T.features.find((f) => f.id === id)
export const featuresForDiagram = (code: string) => T.features.filter((f) => f.diagrams.includes(code))

/* ---------- 標籤與數量（全部經由 Tag） ---------- */

const GoalTag = ({ goal }: { goal: string }) => <Tag tone={GOAL_TONE[goal]}>{goal}</Tag>
const PhaseTag = ({ phase }: { phase: string }) => <Tag tone={PHASE_TONE[phase]}>{phase}</Tag>

function Counts({ f }: { f: F }) {
  const tickets = f.specs.filter((s) => s.issue).length + f.maps.length
  return (
    <span className="flex shrink-0 items-center gap-2.5 text-xs text-muted-foreground tabular-nums">
      <span className="inline-flex items-center gap-1" title="說明的圖"><ImageIcon className="size-3.5" />{f.diagrams.length}</span>
      <span className="inline-flex items-center gap-1" title="規格與地圖票"><Ticket className="size-3.5" />{tickets}</span>
      <span className="inline-flex items-center gap-1" title="決策紀錄"><FileText className="size-3.5" />{f.adrs.length}</span>
    </span>
  )
}

/* ---------- 讀 Sheets 的小工具 ---------- */

function useLive() {
  const st = useSheet()
  const status = (id: string) => (st.kind === "ok" ? st.features.find((f) => f.id === id)?.status : undefined)
  const note = (id: string) => (st.kind === "ok" ? st.features.find((f) => f.id === id) : undefined)
  const specProg = (issue: number | null, name: string) => (st.kind === "ok" ? st.specs.find((x) => (issue ? x.url.endsWith(`/${issue}`) : x.name === name))?.progress : undefined)
  const tickets = (id: string) => {
    if (st.kind !== "ok") return { done: 0, total: 0 }
    const sp = Array.from(new Map(st.specs.filter((x) => x.fid === id && x.total).map((x) => [x.url, x])).values())
    return { done: sp.reduce((a, x) => a + (x.done ?? 0), 0), total: sp.reduce((a, x) => a + (x.total ?? 0), 0) }
  }
  return { st, status, note, specProg, tickets }
}

/* ---------- 功能詳情：側邊面板與完整頁共用 ---------- */

export function FeatureDetail({ id, full }: { id: string; full?: boolean }) {
  const { st, note, specProg } = useLive()
  const f = featureById(id)
  if (!f) return <EmptyState title={`找不到功能 ${id}`} />
  const live = note(id)
  return (
    <DetailLayout full={full} props={
      <Props note="狀態與說明即時讀 Sheets，其餘取自功能清單。">
        <Prop k="狀態"><span className="inline-flex items-center gap-2"><StatusIcon s={live?.status} />{statusLabel(live?.status)}</span></Prop>
        <Prop k="Phase"><PhaseTag phase={f.phase} /></Prop>
        <Prop k="目標"><GoalTag goal={f.goal} /></Prop>
        <Prop k="數量"><Counts f={f} /></Prop>
        {live?.updated && <Prop k="更新日"><span className="tabular-nums">{live.updated}</span></Prop>}
      </Props>
    }>
      <DetailTitle title={f.name} sub={<span className="inline-flex items-center gap-1.5">屬於目標<GoalTag goal={f.goal} /></span>} />
      <Section title="所屬目標">
        <a href="#req/trace" className="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm hover:bg-accent/60">
          <span className="mt-1.5 size-2 shrink-0 rounded-full" style={{ background: GOAL_TONE[f.goal] }} />
          <span><span className="font-medium">{f.goal}</span><span className="block text-muted-foreground">{GOAL_NOTE[f.goal]}</span></span>
        </a>
      </Section>
      <Section title="說明"><p className="text-sm leading-relaxed">{live?.note || (st.kind === "loading" ? "讀取中…" : "Sheets 沒有這個功能的備註。")}</p></Section>
      <Section title="對應的圖">
        {f.diagrams.length ? (
          <div className="grid gap-3 sm:grid-cols-2">
            {f.diagrams.map((d) => {
              const pg = pages.find((x) => x.code === d)
              return (
                <a key={d} href={`#${d.toLowerCase()}`} className="group overflow-hidden rounded-lg border hover:border-foreground/30">
                  {pg?.img && <div className="flex h-32 items-center justify-center bg-white p-2"><img src={pg.img} alt={pg.name} loading="lazy" className="max-h-full max-w-full object-contain" /></div>}
                  <div className="border-t px-3 py-2 text-sm"><span className="font-mono text-xs text-muted-foreground">{d}</span> {pg?.name}</div>
                </a>
              )
            })}
          </div>
        ) : <p className="text-sm text-muted-foreground">還沒有圖。</p>}
      </Section>
      <Section title="規格票">
        <ul className="divide-y rounded-lg border text-sm">
          {f.maps.map((n) => <li key={n} className="flex items-center gap-3 px-3 py-2"><Tag mono href={`${GH}/issues/${n}`}>#{n}</Tag><span className="min-w-0 flex-1">地圖</span></li>)}
          {f.specs.map((x, i) => (
            <li key={i} className="flex items-center gap-3 px-3 py-2">
              {x.issue ? <Tag mono href={`${GH}/issues/${x.issue}`}>#{x.issue}</Tag> : <Tag>舊規格</Tag>}
              <span className="min-w-0 flex-1">{x.name}</span>
              {specProg(x.issue, x.name) && <Tag>{specProg(x.issue, x.name)}</Tag>}
            </li>
          ))}
          {!f.specs.length && !f.maps.length && <li className="px-3 py-2 text-muted-foreground">還沒有規格</li>}
        </ul>
      </Section>
      <Section title="決策紀錄（ADR）">
        {f.adrs.length
          ? <ul className="space-y-1.5 text-sm">{f.adrs.map((a) => <li key={a} className="flex items-start gap-2"><Tag mono href={adrUrl(a)}>ADR-{a}</Tag><span className="min-w-0 leading-snug">{T.adrs[a].title}</span></li>)}</ul>
          : <p className="text-sm text-muted-foreground">沒有</p>}
      </Section>
    </DetailLayout>
  )
}

/** 圖的詳情右欄用：這張圖支撐哪些功能。 */
export function DiagramFeatures({ code }: { code: string }) {
  const fs = featuresForDiagram(code)
  if (!fs.length) return null
  return <Prop k="支撐的功能"><span className="block space-y-1">{fs.map((f) => <a key={f.id} href={`#req/trace/${f.id}`} className="block text-xs leading-snug hover:underline"><span className="font-mono text-muted-foreground">{f.id}</span> {f.name}</a>)}</span></Prop>
}

/* ---------- 需求頁：用共用的 Explorer，這裡只定義功能長什麼樣 ---------- */

type Row = F & { status?: string }

/** 預存視角。進度與追溯是內建的，使用者存的視角放在瀏覽器（km-req-views）。 */
const VIEWS: SavedView[] = [
  { id: "progress", name: "進度", builtin: true, summary: true, display: { mode: "board", group: "status" } },
  { id: "trace", name: "追溯", builtin: true, display: { mode: "list", group: "goal" } },
]

function ProgressKpis() {
  const { st } = useLive()
  const fs = st.kind === "ok" ? st.features : []
  const p1 = fs.filter((f) => f.phase === "Phase 1")
  const uniq = st.kind === "ok" ? Array.from(new Map(st.specs.filter((x) => x.total).map((x) => [x.url, x])).values()) : []
  const done = uniq.reduce((a, x) => a + (x.done ?? 0), 0), total = uniq.reduce((a, x) => a + (x.total ?? 0), 0)
  const v = (x: number) => (st.kind === "ok" ? x : "—")
  const count = (s: StatusKey) => fs.filter((f) => f.status === s).length
  return (
    <div className="border-b px-4 py-4 sm:px-6">
      <KpiRow>
        <Kpi label="Phase 1 完成" value={<Fraction a={v(p1.filter((f) => f.status === "Done").length)} b={v(p1.length)} />} hint="工作全部完成並已併入 dev 的功能" />
        <Kpi label="進行中" value={v(count("In progress"))} hint="有規格正在實作的功能" />
        <Kpi label="Backlog" value={v(count("Backlog"))} hint="只有方向、還沒有規格的功能" />
        <Kpi label="工作票" value={<Fraction a={v(done)} b={v(total)} />} hint="已關閉的子票（共用規格只算一次）" />
      </KpiRow>
    </div>
  )
}

/** 需求頁：合併原本的專案進度與需求追溯，用預存視角切換。網址是 #req/<視角>/<功能編號>。 */
export function RequirementsPage({ viewId, selected }: { viewId?: string; selected?: string }) {
  const { st, status, specProg, tickets } = useLive()
  const latest = st.kind === "ok" ? st.features.map((f) => f.updated).sort().at(-1) : undefined
  const rows: Row[] = T.features.map((f) => ({ ...f, status: status(f.id) }))
  const n = (pred: (f: Row) => boolean) => rows.filter(pred).length
  const filters = useMemo(() => [
    selectField("status", "狀態", <StatusIcon s="Backlog" />, STATUS_ORDER.map((v) => ({ value: v, label: statusLabel(v), icon: <StatusIcon s={v} />, count: st.kind === "ok" ? n((f) => f.status === v) : undefined }))),
    selectField("goal", "目標", <Target className="size-3.5" />, GOALS.map((g) => ({ value: g, label: g, icon: <span className="size-2 rounded-full" style={{ background: GOAL_TONE[g] }} />, count: n((f) => f.goal === g) }))),
    selectField("phase", "Phase", <Flag className="size-3.5" />, PHASES.map((p) => ({ value: p, label: p, icon: <span className="size-2 rounded-full" style={{ background: PHASE_TONE[p] }} />, count: n((f) => f.phase === p) }))),
    selectField("dia", "圖", <ImageIcon className="size-3.5" />, ["有圖", "沒有圖"].map((v) => ({ value: v, label: v, count: n((f) => (f.diagrams.length ? "有圖" : "沒有圖") === v) }))),
    textField("name", "名稱或編號"),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [st.kind])
  const dot = (tone: string) => <span className="size-2.5 rounded-full" style={{ background: tone }} />
  const schema: ListSchema<Row> = {
    scope: "req", noun: "個功能", items: rows, views: VIEWS, modes: ["list", "board"],
    defaults: { mode: "list", group: "status", order: "id", sub: true, empty: false, fields: ["id", "status", "goal", "phase", "counts"] },
    fields: { id: "編號", status: "狀態", goal: "目標", phase: "Phase", counts: "圖／票／ADR 數" },
    groups: {
      status: { label: "狀態", keys: STATUS_ORDER, keyOf: (f) => f.status ?? "", label_: statusLabel, icon: (k) => <StatusIcon s={k} /> },
      goal: { label: "目標", keys: GOALS, keyOf: (f) => f.goal, icon: (k) => dot(GOAL_TONE[k]), note: (k) => GOAL_NOTE[k] },
      phase: { label: "Phase", keys: PHASES, keyOf: (f) => f.phase, icon: (k) => dot(PHASE_TONE[k]) },
    },
    orders: {
      id: { label: "編號", cmp: (a, b) => a.id.localeCompare(b.id) },
      name: { label: "名稱", cmp: (a, b) => a.name.localeCompare(b.name, "zh-Hant") },
      phase: { label: "Phase", cmp: (a, b) => a.phase.localeCompare(b.phase) || a.id.localeCompare(b.id) },
    },
    filters,
    get: (f, k) => k === "status" ? f.status ?? "" : k === "goal" ? f.goal : k === "phase" ? f.phase : k === "dia" ? (f.diagrams.length ? "有圖" : "沒有圖") : `${f.id} ${f.name}`,
    id: (f) => f.id, code: (f) => f.id, status: (f) => f.status, title: (f) => f.name,
    labels: (f, has, group) => <>
      {has("goal") && group !== "goal" && <GoalTag goal={f.goal} />}
      {has("phase") && group !== "phase" && <PhaseTag phase={f.phase} />}
    </>,
    meta: (f, has) => has("counts") ? <Counts f={f} /> : null,
    cardFoot: (f) => { const t = tickets(f.id); return t.total > 0 ? <div className="mt-2"><Meter done={t.done} total={t.total} unit="張票" /></div> : null },
    childrenLabel: "顯示子項目（規格票）",
    children: (f) => [
      ...f.maps.map((m) => ({ key: `m${m}`, code: `#${m}`, title: "地圖", href: `${GH}/issues/${m}` })),
      ...f.specs.map((x, i) => ({ key: `s${i}`, code: x.issue ? `#${x.issue}` : "舊規格", title: x.name, href: x.issue ? `${GH}/issues/${x.issue}` : undefined, tag: specProg(x.issue, x.name) })),
    ],
    peek: { title: (f) => f.name, fullHref: (f) => `#feature/${f.id}`, render: (f) => <FeatureDetail id={f.id} /> },
    summary: <ProgressKpis />,
    notice: st.kind === "loading"
      ? <div className="flex items-center gap-2 px-4 py-2 text-xs text-muted-foreground sm:px-6"><RefreshCw className="size-3.5 animate-spin" />正在讀 Sheets。第一次開啟時，請在畫面上同意讀取 Claude Docs。</div>
      : st.kind === "off" ? <div className="px-4 py-2 text-xs text-muted-foreground sm:px-6">狀態讀不到：{st.msg}</div> : undefined,
  }
  return (
    <>
      <PageChrome desc={<>每個功能做到哪，以及它對應的商業目標、圖、規格票與決策紀錄。「進度」依狀態看板加上數字，「追溯」依目標分組。狀態即時讀 Sheets「rent-poc 專案管理」，只讀不寫；目標說明與圖、ADR 的對應由 Claude 依內容整理。甘特圖要有開始日與預計完成日，Sheets 目前沒有，所以先不做。</>}
        meta={latest ? `資料更新於 ${latest}` : undefined}
        actions={<Button asChild variant="outline" size="sm"><a href={PROGRESS_URL} target="_blank" rel="noopener">原本的儀表板<ArrowUpRight /></a></Button>} />
      <Explorer s={schema} viewId={viewId} selected={selected} />
    </>
  )
}

export function FeaturePage({ id }: { id: string }) {
  return <><PageChrome meta={featureById(id)?.goal} /><Body><FeatureDetail id={id} full /></Body></>
}
