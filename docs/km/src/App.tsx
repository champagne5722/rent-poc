// 外框：照共用 skill html-effectiveness 的長報告版型（Sidebar inset）。左邊是側邊選單，右邊是內容面板，面板頂端是收合鈕與路徑導覽。
// class 名稱與範本相同，樣式來自範本的 long-report.css（建置時由 scripts/sync.mjs 複製）。頁面內容在 src/pages，導覽設定在 src/nav.ts。
import { Fragment, useEffect, useState } from "react"
import { TooltipProvider } from "@/components/ui/tooltip"
import { DESIGN_CATS, designs } from "@/data"
import { CHROME_SLOT } from "@/kit"
import { MAIN_NAV, REF_NAV, redirect, resolve, type NavItem } from "@/nav"
import { DesignPage } from "@/pages/Design"
import { AtlasPage } from "@/pages/Atlas"
import { FeaturePage, RequirementsPage } from "@/pages/Features"
import { GuidePage, HomePage } from "@/pages/Home"
import { SearchPage } from "@/pages/Search"

function useRoute() {
  const get = () => {
    const h = location.hash.slice(1) || "home"
    const to = redirect(h)
    if (to) { history.replaceState(null, "", `#${to}`); return to }
    return h
  }
  const [r, setR] = useState(get)
  useEffect(() => {
    const on = () => setR(get())
    addEventListener("hashchange", on)
    return () => removeEventListener("hashchange", on)
  }, [])
  return r
}

/** 在任何頁按 / 或 ⌘K（Windows 是 Ctrl+K）跳到搜尋。正在輸入文字時，/ 不攔。 */
function useSearchShortcut() {
  useEffect(() => {
    const on = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName))
      if ((e.key === "k" && (e.metaKey || e.ctrlKey)) || (e.key === "/" && !typing)) {
        e.preventDefault()
        if (location.hash !== "#search") location.hash = "search"
        else document.querySelector<HTMLInputElement>("input[aria-label='搜尋知識庫']")?.focus()
      }
    }
    addEventListener("keydown", on)
    return () => removeEventListener("keydown", on)
  }, [])
}

function Item({ href, active, children, badge }: { href: string; active: boolean; children: React.ReactNode; badge?: React.ReactNode }) {
  return <li><a className="sb-btn" href={href} data-active={String(active)}>{children}{badge != null && <span className="sb-badge">{badge}</span>}</a></li>
}

function NavGroup({ label, items, active }: { label?: string; items: NavItem[]; active: string }) {
  return (
    <div className="sb-group">
      {label && <div className="sb-group-label">{label}</div>}
      <ul className="sb-menu">{items.map((n) => <Item key={n.id} href={`#${n.id}`} active={active === n.id}><n.icon className="size-4 shrink-0" /><span className="lb">{n.label}</span></Item>)}</ul>
    </div>
  )
}

function SideMenu({ active }: { active: string }) {
  return (
    <aside className="sb" id="sb" aria-label="知識庫導覽">
      <div className="sb-header">
        <a href="#home" className="flex flex-col gap-0.5 px-2 py-1 text-inherit no-underline">
          <b className="text-[15px] font-semibold">rent-poc 知識庫</b>
          <span className="text-xs text-muted-foreground">每個設計是一篇長報告</span>
        </a>
      </div>
      <div className="sb-content">
        <NavGroup items={MAIN_NAV} active={active} />
        {DESIGN_CATS.map((c) => {
          const ds = designs.filter((x) => x.cat === c)
          if (!ds.length) return null
          return (
            <div key={c} className="sb-group">
              <div className="sb-group-label">設計：{c}</div>
              <ul className="sb-menu">{ds.map((x) => <Item key={x.id} href={`#design/${x.id}`} active={active === `design/${x.id}`}><span className="lb">{x.name}</span></Item>)}</ul>
            </div>
          )
        })}
        <NavGroup label="參考" items={REF_NAV} active={active} />
      </div>
    </aside>
  )
}

export default function App() {
  const route = useRoute()
  const r = resolve(route)
  const [collapsed, setCollapsed] = useState(false)
  const [mobile, setMobile] = useState(false)
  useSearchShortcut()
  useEffect(() => { setMobile(false) }, [route])
  useEffect(() => {
    const on = (e: KeyboardEvent) => { if (e.key === "Escape") setMobile(false) }
    addEventListener("keydown", on)
    return () => removeEventListener("keydown", on)
  }, [])
  const toggle = () => { if (matchMedia("(max-width: 767px)").matches) setMobile(!mobile); else setCollapsed(!collapsed) }

  let view = <HomePage />
  const design = r.kind === "design" ? designs.find((x) => x.id === r.sub) : undefined
  if (design) view = <DesignPage x={design} focus={r.third} />
  else if (r.kind === "req") view = <RequirementsPage viewId={r.sub} selected={r.third} />
  else if (r.kind === "feature") view = <FeaturePage id={r.sub!} />
  else if (r.kind === "atlas") view = <AtlasPage focus={r.sub} />
  else if (r.kind === "guide") view = <GuidePage />
  else if (r.kind === "search") view = <SearchPage />

  return (
    <TooltipProvider>
      <div className="sb-wrap" data-state={collapsed ? "collapsed" : "expanded"} data-mobile={mobile ? "open" : undefined}>
        <SideMenu active={r.nav} />
        <div className="sb-backdrop" onClick={() => setMobile(false)} />
        <main className="sb-inset">
          <header className="sb-inset-head">
            <button className="btn ghost icon-sm" type="button" aria-label="收合或展開導覽" aria-controls="sb" onClick={toggle}>
              <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><rect width="18" height="18" x="3" y="3" rx="2" /><path d="M9 3v18" /></svg>
            </button>
            <div className="separator vertical" />
            <nav className="breadcrumb" aria-label="路徑">
              <ol>
                <li className="hidden sm:inline-flex"><a href="#home">rent-poc 知識庫</a></li>
                {r.crumbs.map(([label, href], i) => (
                  <Fragment key={i}>
                    <li className={`sep${i === 0 ? " hidden sm:inline-flex" : ""}`} aria-hidden="true" />
                    <li>{href ? <a href={href}>{label}</a> : <span aria-current="page">{label}</span>}</li>
                  </Fragment>
                ))}
              </ol>
            </nav>
            <div id={CHROME_SLOT} className="flex min-w-0 flex-1 items-center gap-2" />
          </header>
          <div className="sb-inset-body" key={r.kind + (r.sub ?? "")}>{view}</div>
        </main>
      </div>
    </TooltipProvider>
  )
}
