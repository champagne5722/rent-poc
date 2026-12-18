// 總覽與參考頁。
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Search } from "lucide-react"
import { atlasHref, diagramTypes, pages, sections, topics, updates } from "@/data"
import { useSheet } from "@/sheet"
import { Body, Fraction, Kpi, KpiRow, LIST_ROW, PageChrome, Panel, Tag } from "@/kit"
import { SECTION_ICON } from "@/nav"
import { REPORTS } from "@/pages/Reports"

export function HomePage() {
  const st = useSheet()
  const done = pages.filter((p) => p.status === "定案").length
  const gap = pages.length - done
  const fs = st.kind === "ok" ? st.features : []
  const p1 = fs.filter((f) => f.phase === "Phase 1")
  const v = (x: number) => (st.kind === "ok" ? x : "—")
  return (
    <>
      <PageChrome desc="找東西的入口。圖的正本在設計圖冊，這裡只負責分類、搜尋與跳轉；點進每張圖看到的是圖冊那一段的現行版本。" meta={`圖冊最近更新 ${updates[0]?.date ?? ""}`} />
      <Body>
        <KpiRow>
          <Kpi label="已定案的圖" value={done} hint={`分在 ${sections.length} 個區塊`} />
          <Kpi label="待畫的圖" value={gap} hint="畫好先給你確認才放進來" href="#gaps" />
          <Kpi label="Phase 1 功能完成" value={<Fraction a={v(p1.filter((f) => f.status === "Done").length)} b={v(p1.length)} />} hint="即時讀 Sheets" href="#req/progress" />
          <Kpi label="現行的報告" value={REPORTS.filter((r) => r.status === "現行").length} hint={`另有 ${REPORTS.filter((r) => r.status !== "現行").length} 份舊版參考`} href="#reports" />
        </KpiRow>
        <a href="#search" className="flex items-center gap-3 rounded-xl border bg-background px-4 py-3 text-sm text-muted-foreground hover:bg-accent/60">
          <Search className="size-4 shrink-0" />
          <span className="flex-1">搜尋圖、圖冊的主題、需求、決策紀錄與報告</span>
          <kbd className="rounded border px-1.5 font-mono text-xs">/</kbd>
        </a>
        <Panel title="六區" desc="照你會問的問題分，每區列出常用的圖種與張數。" flush>
          {sections.map((s) => {
            const I = SECTION_ICON[s.icon]
            const ps = pages.filter((p) => p.section === s.id)
            const g = ps.filter((p) => p.status === "待畫").length
            return (
              <a key={s.id} href={`#${s.id}`} className={`${LIST_ROW} py-3 last:border-b-0`}>
                <I className="size-4 shrink-0 text-muted-foreground" />
                <span className="w-36 shrink-0 font-medium">{s.no}. {s.name}</span>
                <span className="min-w-0 flex-1 truncate text-muted-foreground">{s.question}</span>
                <span className="hidden gap-1.5 md:flex"><Tag>{ps.length - g} 張定案</Tag>{g > 0 && <Tag>{g} 張待畫</Tag>}</span>
              </a>
            )
          })}
        </Panel>
        <Panel title="圖冊最近更新" desc="直接讀設計圖冊的更新紀錄，最新的在上面。" flush>
          {updates.map((u, i) => (
            <a key={i} href={u.codes[0] ? `#${u.codes[0].toLowerCase()}` : "#home"} className={`${LIST_ROW} items-start py-2.5 last:border-b-0`}>
              <span className="w-24 shrink-0 text-xs text-muted-foreground tabular-nums">{u.date}</span>
              <span className="min-w-0 flex-1 line-clamp-2">{u.text}</span>
            </a>
          ))}
        </Panel>
        <Panel title="圖冊的主題" desc="長報告的每一段，點了直接跳到圖冊那一段。" flush>
          {topics.map((t) => {
            const href = atlasHref(t.id)
            return (
              <a key={t.id} href={href ?? "#home"} target={href ? "_blank" : undefined} rel="noopener" className={`${LIST_ROW} py-2.5 last:border-b-0`}>
                <span className="w-20 shrink-0 text-xs text-muted-foreground">{t.group}</span>
                <span className="min-w-0 flex-1">{t.title}</span>
              </a>
            )
          })}
        </Panel>
      </Body>
    </>
  )
}

export function GuidePage() {
  return (
    <>
      <PageChrome desc="先決定問題，再挑圖。一張圖只回答一類問題。畫新圖前先查這張表。" />
      <Body>
        <Panel title="圖種對照" flush>
          <Table>
            <TableHeader><TableRow><TableHead className="pl-4">圖</TableHead><TableHead>擅長回答</TableHead><TableHead>不要拿來</TableHead></TableRow></TableHeader>
            <TableBody>{diagramTypes.map(([a, b, c]) => <TableRow key={a}><TableCell className="pl-4 font-medium">{a}</TableCell><TableCell className="whitespace-normal">{b}</TableCell><TableCell className="whitespace-normal text-muted-foreground">{c}</TableCell></TableRow>)}</TableBody>
          </Table>
        </Panel>
      </Body>
    </>
  )
}
