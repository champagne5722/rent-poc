// 六區與待畫的圖，用長報告的寫法：先重點，再每張圖一段，最後是還沒畫的圖。圖的內容都來自設計圖冊。
import { ArrowUpRight } from "lucide-react"
import { atlasHref, pages, sections, updates, type Page, type Section } from "@/data"
import { featuresForDiagram } from "@/pages/Features"
import { Notes, PageChrome, ReportFigure, ReportLayout, type ReportSection } from "@/kit"

const SOURCE = <>資料來源：設計圖冊的目錄與匯出檔（<code>docs/design-atlas/</code>），建置時讀取。圖冊最近更新 {updates[0]?.date ?? ""}。</>

const link = "text-primary underline-offset-4 hover:underline"

function DiagramSection(p: Page): ReportSection {
  const href = atlasHref(p.id)
  const fs = featuresForDiagram(p.code!)
  return {
    id: p.id,
    title: p.title,
    body: (
      <>
        <p>回答的問題：{p.question}。</p>
        <ReportFigure src={p.img!} alt={`${p.code}：${p.title}`} label={p.code!} />
        <Notes>
          <li>{p.type}，{p.cat}，定案於 {p.date}。</li>
          {fs.length > 0 && <li>支撐的功能：{fs.map((f, i) => <span key={f.id}>{i > 0 && "、"}<a href={`#feature/${f.id}`} className={link}>{f.id} {f.name}</a></span>)}。</li>}
          {p.basis && <li>依據：{p.basis}。</li>}
          <li>
            {href && <><a href={href} target="_blank" rel="noopener" className={link}>在圖冊看這一段<ArrowUpRight className="inline size-3" /></a>，或</>}
            <a href={`#${p.id}`} className={link}>{href ? "看" : ""}這張圖的完整頁</a>。
          </li>
        </Notes>
      </>
    ),
  }
}

function GapTable({ items }: { items: Page[] }) {
  return (
    <div className="overflow-x-auto rounded-xl border">
      <table className="w-full text-sm">
        <thead className="bg-muted/50 text-left"><tr><th className="w-10 px-3 py-2 font-semibold">#</th><th className="px-3 py-2 font-semibold">要畫的圖</th><th className="px-3 py-2 font-semibold">要回答的問題</th><th className="w-24 px-3 py-2 font-semibold">圖種</th></tr></thead>
        <tbody>{items.map((p, i) => <tr key={p.id} className="border-t align-top"><td className="px-3 py-2 tabular-nums text-muted-foreground">{i + 1}</td><td className="px-3 py-2 font-medium">{p.name}</td><td className="px-3 py-2">{p.question}</td><td className="px-3 py-2 whitespace-nowrap">{p.type}</td></tr>)}</tbody>
      </table>
    </div>
  )
}

export function SectionReport({ s }: { s: Section }) {
  const done = pages.filter((p) => p.section === s.id && p.status === "定案")
  const gaps = pages.filter((p) => p.section === s.id && p.status === "待畫")
  const list: ReportSection[] = [
    {
      id: "summary", title: "重點",
      body: done.length
        ? <><p>這一區有 {done.length} 張定案的圖{gaps.length ? `，還有 ${gaps.length} 張待畫` : ""}。每張圖的標題就是它的結論：</p>
            <ul className="list-disc space-y-1 pl-5">{done.map((p) => <li key={p.id}><b>{p.code}</b>：{p.title}</li>)}</ul></>
        : <p>這一區還沒有定案的圖，{gaps.length} 張待畫，列在最後一段。</p>,
    },
    ...done.map(DiagramSection),
    ...(gaps.length ? [{ id: "gaps", title: "還沒畫的圖", body: <><p>下面 {gaps.length} 張還沒畫。畫好先給你確認，定案後放進圖冊，這裡會自動出現。</p><GapTable items={gaps} /></> }] : []),
  ]
  return (
    <>
      <PageChrome desc={`常用的圖種：${s.types}。`} meta={`${done.length} 張定案${gaps.length ? `，${gaps.length} 張待畫` : ""}`} />
      <ReportLayout title={s.name}
        lead={<><p>這一頁回答：{s.question}。</p><p className="text-sm text-muted-foreground">先讀「重點」的結論，再照順序看每張圖；圖的正本在設計圖冊。</p></>}
        sections={list} source={SOURCE} />
    </>
  )
}

export function GapsReport() {
  const gaps = pages.filter((p) => p.status === "待畫")
  const bySection = sections.map((s) => [s, gaps.filter((p) => p.section === s.id)] as const).filter(([, g]) => g.length)
  const list: ReportSection[] = [
    { id: "summary", title: "重點", body: <><p>六區還缺 {gaps.length} 張圖，分在 {bySection.length} 區：</p><ul className="list-disc space-y-1 pl-5">{bySection.map(([s, g]) => <li key={s.id}><b>{s.name}</b>：{g.map((p) => p.name).join("、")}</li>)}</ul></> },
    ...bySection.map(([s, g]) => ({ id: s.id, title: s.name, body: <><p>這一區回答：{s.question}。</p><GapTable items={g} /></> })),
    { id: "how", title: "畫好之後", body: <p>每張都用 diagram-design skill 畫，先給你確認，定案後放進設計圖冊，這裡就不再列出。</p> },
  ]
  return (
    <>
      <PageChrome meta={`${gaps.length} 張待畫`} />
      <ReportLayout title="待畫的圖" lead={<><p>這一頁列出六區裡還缺的圖，以及每張要回答的問題。</p><p className="text-sm text-muted-foreground">先讀「重點」，再照區看要畫什麼。</p></>} sections={list} source={SOURCE} />
    </>
  )
}
