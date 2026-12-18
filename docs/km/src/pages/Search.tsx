// 搜尋：一個框同時找圖、圖冊的主題、需求、決策紀錄與報告。按 / 或 ⌘K 從任何頁跳來。
import trace from "@/trace.json"
import { useEffect, useMemo, useRef, useState } from "react"
import { ArrowUpRight, Search } from "lucide-react"
import { Input } from "@/components/ui/input"
import { adrs, atlasHref, pages, topics } from "@/data"
import { Body, GH, LIST_ROW, PageChrome, Panel, Tag } from "@/kit"
import { REPORTS } from "@/pages/Reports"

type Hit = { kind: string; code?: string; title: string; sub?: string; href: string; external?: boolean; hay: string }
type F = { id: string; goal: string; name: string; diagrams: string[]; specs: { name: string }[] }
const T = trace as unknown as { features: F[] }

const KIND_ORDER = ["圖", "圖冊的主題", "需求", "決策紀錄", "報告"]
const hay = (...xs: (string | undefined)[]) => xs.filter(Boolean).join(" ").toLowerCase()

const INDEX: Hit[] = [
  ...pages.map((p) => ({ kind: "圖", code: p.code ?? "待畫", title: p.name, sub: p.question, href: `#${p.id}`, hay: hay(p.code, p.name, p.question, p.type, p.basis, p.status) })),
  ...topics.flatMap((t) => { const h = atlasHref(t.id); return h ? [{ kind: "圖冊的主題", title: t.title, sub: t.group, href: h, external: true, hay: hay(t.title, t.group) }] : [] }),
  ...T.features.map((f) => ({ kind: "需求", code: f.id, title: f.name, sub: f.goal, href: `#feature/${f.id}`, hay: hay(f.id, f.name, f.goal, ...f.diagrams, ...f.specs.map((s) => s.name)) })),
  ...adrs.map((a) => ({ kind: "決策紀錄", code: `ADR-${a.no}`, title: a.title, sub: a.status, href: `${GH}/blob/dev/docs/adr/${a.file}`, external: true, hay: hay(`adr-${a.no}`, a.no, a.title, a.status) })),
  ...REPORTS.map((r) => ({ kind: "報告", title: r.title, sub: `${r.kind}・${r.status}・${r.date}`, href: `#report/${r.id}`, hay: hay(r.title, r.about, r.kind, r.status) })),
]


function find(q: string): Hit[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return []
  return INDEX.filter((h) => words.every((w) => h.hay.includes(w)))
}

const SAMPLES = ["小林", "包租", "證明", "D-24", "簽約", "競品"]

export function SearchPage() {
  const [q, setQ] = useState(() => { try { return sessionStorage.getItem("km-search") ?? "" } catch { return "" } })
  const box = useRef<HTMLInputElement>(null)
  useEffect(() => { box.current?.focus() }, [])
  useEffect(() => { try { sessionStorage.setItem("km-search", q) } catch { /* 不存也能用 */ } }, [q])
  const hits = useMemo(() => find(q), [q])
  const groups = KIND_ORDER.map((k) => [k, hits.filter((h) => h.kind === k)] as const).filter(([, hs]) => hs.length)
  const open = (h: Hit) => { if (h.external) window.open(h.href, "_blank", "noopener"); else location.hash = h.href.slice(1) }
  return (
    <>
      <PageChrome desc="一個框同時找圖、圖冊的主題、需求、決策紀錄與報告。在任何頁按 / 或 ⌘K 都會跳到這裡。" meta={`可搜尋 ${INDEX.length} 項`} />
      <Body>
        <label className="relative block">
          <Search className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input ref={box} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter" && hits[0]) open(hits[0]) }}
            placeholder="輸入關鍵字，空格分開多個詞" aria-label="搜尋知識庫" className="h-11 pl-9 text-base" />
        </label>
        {!q.trim() && (
          <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">試試：
            {SAMPLES.map((s) => <button key={s} type="button" onClick={() => setQ(s)} className="rounded-md border px-2 py-0.5 hover:bg-accent">{s}</button>)}
          </p>
        )}
        {q.trim() && hits.length === 0 && <p className="text-sm text-muted-foreground">找不到「{q}」。換個詞，或少打幾個字。</p>}
        {groups.map(([k, hs]) => (
          <Panel key={k} title={k} desc={`${hs.length} 項`} flush>
            {hs.slice(0, 12).map((h, i) => (
              <a key={i} href={h.href} target={h.external ? "_blank" : undefined} rel={h.external ? "noopener" : undefined} className={`${LIST_ROW} py-2.5 last:border-b-0`}>
                {h.code && <span className="w-16 shrink-0 font-mono text-xs text-muted-foreground">{h.code}</span>}
                <span className="min-w-0 flex-1"><span className="block truncate">{h.title}</span>{h.sub && <span className="block truncate text-xs text-muted-foreground">{h.sub}</span>}</span>
                {h.external ? <ArrowUpRight className="size-4 shrink-0 text-muted-foreground" /> : <Tag>{k}</Tag>}
              </a>
            ))}
            {hs.length > 12 && <p className="px-4 py-2 text-xs text-muted-foreground sm:px-6">還有 {hs.length - 12} 項，多打一個詞縮小範圍。</p>}
          </Panel>
        ))}
      </Body>
    </>
  )
}
