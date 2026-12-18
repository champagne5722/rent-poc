// 外框：側邊欄、頂部列（麵包屑、星號、頁面說明）、內容。頁面內容在 src/pages，導覽設定在 src/nav.ts。
import { useEffect, useState } from "react"
import { Moon, Star, Sun } from "lucide-react"
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from "@/components/ui/breadcrumb"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import {
  Sidebar, SidebarContent, SidebarGroup, SidebarGroupContent, SidebarGroupLabel, SidebarHeader,
  SidebarInset, SidebarMenu, SidebarMenuBadge, SidebarMenuButton, SidebarMenuItem, SidebarProvider, SidebarTrigger,
} from "@/components/ui/sidebar"
import { TooltipProvider } from "@/components/ui/tooltip"
import { pages, sections } from "@/data"
import { CHROME_SLOT } from "@/kit"
import { NAV, redirect, resolve, type NavItem } from "@/nav"
import { DiagramList, DiagramPage } from "@/pages/Diagrams"
import { FeaturePage, RequirementsPage } from "@/pages/Features"
import { GuidePage, HomePage } from "@/pages/Home"
import { ReportPage, REPORTS, ReportsPage } from "@/pages/Reports"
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
    const on = () => {
      const n = get()
      setR((o) => { if (o.split("/")[0] !== n.split("/")[0]) document.querySelector("main")?.scrollTo(0, 0); return n })
    }
    addEventListener("hashchange", on)
    return () => removeEventListener("hashchange", on)
  }, [])
  return r
}

/** 我的最愛：星號標起來的頁，存在瀏覽器。 */
function useFavorites() {
  const [fav, setFav] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem("km-fav") ?? "[]") } catch { return [] } })
  const toggle = (id: string) => setFav((f) => { const n = f.includes(id) ? f.filter((x) => x !== id) : [...f, id]; localStorage.setItem("km-fav", JSON.stringify(n)); return n })
  return { fav, toggle }
}
const favLabel = (id: string) => {
  if (id.startsWith("req/")) { const v = id.split("/")[1]; const n = v === "progress" ? "進度" : v === "trace" ? "追溯" : (JSON.parse(localStorage.getItem("km-req-views") ?? "[]") as { id: string; name: string }[]).find((x) => x.id === v)?.name; return `需求：${n ?? v}` }
  if (id.startsWith("report/")) return REPORTS.find((r) => r.id === id.slice(7))?.title ?? id
  const p = pages.find((x) => x.id === id)
  return p ? (p.code ? `${p.code} ${p.name}` : p.name) : NAV.find((n) => n.id === id)?.label ?? id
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

function ThemeToggle() {
  const [dark, setDark] = useState(() => document.documentElement.classList.contains("dark"))
  const flip = () => { const d = !dark; setDark(d); document.documentElement.classList.toggle("dark", d); localStorage.setItem("km-theme", d ? "dark" : "light") }
  return <Button variant="ghost" size="icon-sm" onClick={flip} aria-label={dark ? "切換成淺色" : "切換成深色"} className="text-muted-foreground">{dark ? <Sun /> : <Moon />}</Button>
}

function NavGroup({ label, items, active }: { label?: string; items: NavItem[]; active: string }) {
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarGroupContent>
        <SidebarMenu>
          {items.map((n) => (
            <SidebarMenuItem key={n.id}>
              <SidebarMenuButton asChild isActive={active === n.id}><a href={`#${n.id}`}><n.icon />{n.label}</a></SidebarMenuButton>
              {n.badge != null && <SidebarMenuBadge>{n.badge}</SidebarMenuBadge>}
            </SidebarMenuItem>
          ))}
        </SidebarMenu>
      </SidebarGroupContent>
    </SidebarGroup>
  )
}

function AppSidebar({ active, fav }: { active: string; fav: string[] }) {
  return (
    <Sidebar>
      <SidebarHeader>
        <a href="#home" className="flex items-center gap-2 px-2 py-1.5">
          <span className="grid size-6 place-items-center rounded-md bg-primary text-[11px] font-bold text-primary-foreground">R</span>
          <span className="text-sm font-semibold">rent-poc 知識庫</span>
        </a>
      </SidebarHeader>
      <SidebarContent>
        <NavGroup items={NAV.filter((n) => n.group === "main")} active={active} />
        {fav.length > 0 && (
          <SidebarGroup>
            <SidebarGroupLabel>我的最愛</SidebarGroupLabel>
            <SidebarGroupContent><SidebarMenu>
              {fav.map((id) => <SidebarMenuItem key={id}><SidebarMenuButton asChild><a href={`#${id}`}><Star className="text-muted-foreground" />{favLabel(id)}</a></SidebarMenuButton></SidebarMenuItem>)}
            </SidebarMenu></SidebarGroupContent>
          </SidebarGroup>
        )}
        <NavGroup label="六區" items={NAV.filter((n) => n.group === "sections")} active={active} />
        <NavGroup label="參考" items={NAV.filter((n) => n.group === "ref")} active={active} />
      </SidebarContent>
    </Sidebar>
  )
}

export default function App() {
  const route = useRoute()
  const r = resolve(route)
  const { fav, toggle } = useFavorites()
  const favId = r.kind === "diagram" ? r.sub! : r.kind === "feature" ? `feature/${r.sub}` : r.kind === "report" ? `report/${r.sub}` : r.kind === "req" ? `req/${r.sub ?? "progress"}` : r.nav
  const starred = fav.includes(favId)
  useSearchShortcut()

  let view = <HomePage />
  const sec = sections.find((s) => s.id === r.nav)
  if (r.kind === "diagram") view = <DiagramPage key={r.sub} p={pages.find((p) => p.id === r.sub)!} />
  else if (r.kind === "section" && sec) view = <DiagramList key={sec.id} scope={sec.id} viewId={r.sub} selected={r.third} desc={`${sec.question}。常用：${sec.types}。`} items={pages.filter((p) => p.section === sec.id)} />
  else if (r.kind === "gaps") view = <DiagramList key="gaps" scope="gaps" viewId={r.sub} selected={r.third} desc="六區裡還缺的圖。每張都會用 diagram-design skill 畫，先給你確認才放進知識庫。" items={pages.filter((p) => p.status === "待畫")} />
  else if (r.kind === "req") view = <RequirementsPage viewId={r.sub} selected={r.third} />
  else if (r.kind === "feature") view = <FeaturePage id={r.sub!} />
  else if (r.kind === "guide") view = <GuidePage />
  else if (r.kind === "search") view = <SearchPage />
  else if (r.kind === "reports") view = <ReportsPage viewId={r.sub} selected={r.third} />
  else if (r.kind === "report") view = <ReportPage id={r.sub!} />

  return (
    <TooltipProvider>
      <SidebarProvider>
        <AppSidebar active={r.nav} fav={fav} />
        <SidebarInset>
          <header className="sticky top-0 z-10 flex h-12 items-center gap-1 border-b bg-background/90 px-3 backdrop-blur">
            <SidebarTrigger />
            <Separator orientation="vertical" className="mx-1 data-[orientation=vertical]:h-4" />
            <Breadcrumb>
              <BreadcrumbList>
                <BreadcrumbItem className="hidden sm:inline-flex"><BreadcrumbLink href="#home">rent-poc 知識庫</BreadcrumbLink></BreadcrumbItem>
                {r.crumbs.map(([label, href], i) => (
                  <span key={i} className="contents">
                    <BreadcrumbSeparator className={i === 0 ? "hidden sm:inline-flex" : ""} />
                    <BreadcrumbItem>{href ? <BreadcrumbLink href={href}>{label}</BreadcrumbLink> : <BreadcrumbPage>{label}</BreadcrumbPage>}</BreadcrumbItem>
                  </span>
                ))}
              </BreadcrumbList>
            </Breadcrumb>
            <Button variant="ghost" size="icon-sm" onClick={() => toggle(favId)} aria-pressed={starred} aria-label={starred ? "從我的最愛移除" : "加到我的最愛"} className="text-muted-foreground">
              <Star className={starred ? "fill-current text-foreground" : ""} />
            </Button>
            <div id={CHROME_SLOT} className="flex min-w-0 flex-1 items-center gap-2" />
            <ThemeToggle />
          </header>
          <main key={r.kind + r.nav + (r.kind === "diagram" || r.kind === "feature" || r.kind === "report" ? r.sub : "")}>{view}</main>
        </SidebarInset>
      </SidebarProvider>
    </TooltipProvider>
  )
}
