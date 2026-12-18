// 長報告的閱讀區：文章（.doc）加右側本頁目錄（.otp），窄螢幕改成文章上方的下拉選單。
// 樣式與結構照共用 skill html-effectiveness 的 templates/long-report.html，class 名稱與範本相同，樣式來自 long-report.css。
// 範本的程式用 #錨點跳轉；知識庫的網址 # 給路由用，所以目錄改成點了捲動，網址記成 #<頁>/<段落>。
import { useEffect, useRef, useState, type ReactNode } from "react"

type Head = { id: string; text: string; depth: string }

/** 捲到某個段落，並把段落記進網址（不重新整理頁面）。 */
export function scrollToSection(base: string, id: string) {
  document.getElementById(id)?.scrollIntoView({ behavior: "smooth", block: "start" })
  history.replaceState(null, "", `#${base}/${id}`)
}

export function Reader({ base, focus, children }: { base: string; focus?: string; children: ReactNode }) {
  const doc = useRef<HTMLElement>(null)
  const [heads, setHeads] = useState<Head[]>([])
  const [active, setActive] = useState("")
  const [menu, setMenu] = useState(false)
  const [zoom, setZoom] = useState<{ src: string; title: string } | null>(null)
  const dlg = useRef<HTMLDialogElement>(null)

  // 讀文章的 h2、h3 產生目錄，並標出目前讀到哪一段。
  useEffect(() => {
    const el = doc.current
    if (!el) return
    const hs = [...el.querySelectorAll<HTMLElement>("h2[id], h3[id]")]
    setHeads(hs.map((h) => ({ id: h.id, text: h.textContent ?? "", depth: h.tagName[1] })))
    const io = new IntersectionObserver((es) => { for (const x of es) if (x.isIntersecting) setActive(x.target.id) }, { rootMargin: "0% 0% -80% 0%" })
    hs.forEach((h) => io.observe(h))
    if (focus) requestAnimationFrame(() => document.getElementById(focus)?.scrollIntoView({ block: "start" }))
    else window.scrollTo(0, 0)
    return () => io.disconnect()
  }, [base, focus])

  // 圖的放大：.zoomable 卡片裡的圖，點了開全螢幕對話框，圖寬最多 1400px。
  useEffect(() => {
    const el = doc.current
    if (!el) return
    const on = (e: MouseEvent) => {
      const img = (e.target as HTMLElement).closest(".zoomable img") as HTMLImageElement | null
      if (!img) return
      const head = img.closest(".zoomable")?.querySelector(".card-head")
      setZoom({ src: img.src, title: head?.firstChild?.textContent ?? "" })
    }
    el.addEventListener("click", on)
    return () => el.removeEventListener("click", on)
  }, [])
  useEffect(() => { if (zoom) dlg.current?.showModal() }, [zoom])
  useEffect(() => {
    if (!menu) return
    const off = () => setMenu(false)
    document.addEventListener("click", off)
    return () => document.removeEventListener("click", off)
  }, [menu])

  const go = (e: React.MouseEvent, id: string) => { e.preventDefault(); setMenu(false); scrollToSection(base, id) }
  const items = heads.map((h) => <a key={h.id} href={`#${base}/${h.id}`} data-id={h.id} data-depth={h.depth} data-active={String(h.id === active)} onClick={(e) => go(e, h.id)}>{h.text}</a>)

  return (
    <div className="reader">
      <article className="doc" ref={doc}>
        <div className="ddbar"><div className="dd">
          <button type="button" className="btn outline sm" aria-haspopup="menu" aria-expanded={menu} onClick={(e) => { e.stopPropagation(); setMenu(!menu) }}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10" /></svg>本頁目錄
          </button>
          <div className="dd-menu" role="menu" data-open={String(menu)}>{items}</div>
        </div></div>
        {children}
      </article>
      <aside className="otp" aria-label="本頁目錄"><nav className="toc"><p className="ttl">本頁目錄</p>{items}</nav></aside>
      {zoom && (
        <dialog ref={dlg} className="dialog demo-full" aria-label="放大的圖" onClose={() => setZoom(null)}>
          <div className="zoombar"><b>{zoom.title}</b><button className="btn outline sm" type="button" onClick={() => dlg.current?.close()}>關閉</button></div>
          <div className="zoombody"><img src={zoom.src} alt={zoom.title} onClick={() => dlg.current?.close()} style={{ width: "100%", maxWidth: 1400, height: "auto", display: "block", margin: "0 auto" }} /></div>
        </dialog>
      )}
    </div>
  )
}
