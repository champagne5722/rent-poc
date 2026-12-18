// 長報告的版面：中間是 680px 的文章，右邊是本頁目錄（窄螢幕改成文章上方的下拉選單）。
// 照共用 skill html-effectiveness 的長報告寫法：頁首兩句帶路、重點、各段一個 h2、頁尾寫資料來源。
// 左側段落導覽由知識庫的側邊欄負責，所以這裡只放本頁目錄。網址的 # 給知識庫的路由用，目錄改用捲動。
import { useEffect, useState, type ReactNode } from "react"
import { Maximize2, Minimize2 } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"

export type ReportSection = { id: string; title: string; body: ReactNode }

const go = (id: string) => document.getElementById(`r-${id}`)?.scrollIntoView({ behavior: "smooth", block: "start" })

function useActive(ids: string[]) {
  const [active, setActive] = useState(ids[0])
  const key = ids.join("|")
  useEffect(() => {
    const ids = key.split("|")
    const els = ids.map((id) => document.getElementById(`r-${id}`)).filter((e): e is HTMLElement => !!e)
    const seen = new Map<string, boolean>()
    const io = new IntersectionObserver((es) => {
      for (const e of es) seen.set(e.target.id.slice(2), e.isIntersecting)
      const first = ids.find((id) => seen.get(id))
      if (first) setActive(first)
    }, { rootMargin: "-56px 0px -60% 0px" })
    els.forEach((e) => io.observe(e))
    return () => io.disconnect()
  }, [key])
  return active
}

export function ReportLayout({ title, lead, sections, source }: { title: string; lead: ReactNode; sections: ReportSection[]; source: ReactNode }) {
  const active = useActive(sections.map((s) => s.id))
  return (
    <div className="flex justify-center gap-12 px-4 py-8 sm:px-8">
      <article className="w-full max-w-[680px] text-[15px] leading-[1.7] text-foreground/85">
        <h1 className="text-[30px] font-bold leading-tight tracking-tight text-foreground">{title}</h1>
        <div className="mt-3 space-y-2 text-base text-foreground">{lead}</div>
        <label className="mt-6 block min-[1180px]:hidden">
          <span className="sr-only">本頁目錄</span>
          <select className="w-full rounded-md border bg-background px-3 py-2 text-sm" value={active} onChange={(e) => go(e.target.value)}>
            {sections.map((s) => <option key={s.id} value={s.id}>{s.title}</option>)}
          </select>
        </label>
        {sections.map((s) => (
          <section key={s.id} id={`r-${s.id}`} className="scroll-mt-16">
            <h2 className="mt-9 mb-3.5 text-[21px] font-semibold leading-snug tracking-tight text-foreground">{s.title}</h2>
            <div className="space-y-4">{s.body}</div>
          </section>
        ))}
        <footer className="mt-12 border-t pt-4 text-xs text-muted-foreground">{source}</footer>
      </article>
      <aside aria-label="本頁目錄" className="sticky top-20 hidden h-fit w-[220px] shrink-0 min-[1180px]:block">
        <p className="mb-2 text-xs font-semibold text-muted-foreground">本頁目錄</p>
        <nav className="space-y-1 border-l">
          {sections.map((s) => (
            <button key={s.id} type="button" onClick={() => go(s.id)}
              className={cn("-ml-px block w-full border-l-2 py-1 pl-3 text-left text-[13px] leading-snug", active === s.id ? "border-foreground font-medium text-foreground" : "border-transparent text-muted-foreground hover:text-foreground")}>
              {s.title}
            </button>
          ))}
        </nav>
      </aside>
    </div>
  )
}

/** 報告裡的圖：預設和文字同寬，點「放大」看原尺寸（可左右捲動）。 */
export function ReportFigure({ src, alt, label }: { src: string; alt: string; label: string }) {
  const [zoom, setZoom] = useState(false)
  return (
    <figure className="overflow-hidden rounded-xl border bg-card">
      <figcaption className="flex items-center justify-between border-b px-3 py-1.5 text-[13px] font-semibold">
        {label}
        <Button variant="ghost" size="sm" onClick={() => setZoom(!zoom)}>{zoom ? <Minimize2 /> : <Maximize2 />}{zoom ? "縮回" : "放大"}</Button>
      </figcaption>
      <div className={cn("bg-white p-2", zoom && "overflow-x-auto")}>
        <img src={src} alt={alt} loading="lazy" className={zoom ? "max-w-none" : "w-full cursor-zoom-in"} onClick={() => !zoom && setZoom(true)} />
      </div>
    </figure>
  )
}

/** 補充資訊：每條一個主題，13px 次要說明色。 */
export function Notes({ children }: { children: ReactNode }) {
  return <ul className="list-disc space-y-1 pl-5 text-[13px] leading-normal text-muted-foreground">{children}</ul>
}
