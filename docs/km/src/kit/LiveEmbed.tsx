// 在知識庫裡直接顯示另一份成品（例如圖冊的某一段），內容永遠是那份成品的現行版本，不存副本。
// 嵌入跑不起來的地方（本機預覽、沒有權限的人）改顯示 fallback 與連結。
import { useEffect, useRef, useState, type ReactNode } from "react"

type Handle = { remove?: () => void }
type EmbedApi = { render?: (el: HTMLElement, call: object) => Promise<Handle> }

export function LiveEmbed({ href, label, fallback }: { href: string; label: string; fallback?: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null)
  const [off, setOff] = useState(false)
  useEffect(() => {
    const el = ref.current
    if (!el) return
    // 嵌入沒跑起來時，div 裡的連結就是給人看的內容。
    const a = document.createElement("a")
    a.href = href; a.target = "_blank"; a.rel = "noopener"; a.textContent = label
    el.replaceChildren(a)
    let handle: Handle | undefined
    let gone = false
    ;(async () => {
      try {
        const api = (await window.claude?.use("embed")) as EmbedApi | null | undefined
        if (gone) return
        if (!api?.render) { setOff(true); return }
        handle = await api.render(el, { server: "Artifacts", tool: "render_artifact", input: { slug: href }, editable: false })
        if (gone) handle?.remove?.()
      } catch { if (!gone) setOff(true) }
    })()
    return () => { gone = true; handle?.remove?.() }
  }, [href, label])
  return (
    <div className="space-y-3">
      <div ref={ref} title={label} className={off ? "text-sm text-primary underline-offset-4 [&_a:hover]:underline" : ""} />
      {off && fallback}
    </div>
  )
}
