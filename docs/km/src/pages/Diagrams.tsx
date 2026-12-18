// 圖的完整頁。六區與待畫的圖的長報告在 DiagramReport.tsx。
import { useState } from "react"
import { ArrowUpRight, BookOpen, Maximize2, Minimize2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { atlasHref, sections, type Page } from "@/data"
import { DiagramFeatures } from "@/pages/Features"
import {
  Body, DIAGRAM_STATUS, DetailLayout, DetailTitle, EmptyState, LiveEmbed, PageChrome, Prop, Props, Section, StatusIcon, Tag,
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
