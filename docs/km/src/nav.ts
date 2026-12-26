// 路由與導覽的唯一來源：側邊選單、路徑導覽都讀這裡。新增頁面時先在這裡加一筆。
// 網址是 #<頁>/<子頁>/<段落>。設計頁是 #design/<設計>/<段落>，段落是圖冊主題、圖（d-24）、報告（r-<id>）的錨點。
import { BookOpen, ChartNoAxesColumn, Home, Images, Search, type LucideIcon } from "lucide-react"
import { designOf, designs } from "@/data"

export type NavItem = { id: string; label: string; icon: LucideIcon }
export const MAIN_NAV: NavItem[] = [
  { id: "search", label: "搜尋", icon: Search },
  { id: "home", label: "總覽", icon: Home },
  { id: "atlas", label: "設計圖冊", icon: Images },
  { id: "req", label: "需求", icon: ChartNoAxesColumn },
]
export const REF_NAV: NavItem[] = [{ id: "guide", label: "每種圖擅長什麼", icon: BookOpen }]

export type Resolved = { kind: "home" | "search" | "atlas" | "req" | "feature" | "design" | "guide"; nav: string; crumbs: [string, string?][]; sub?: string; third?: string }

/** 舊網址轉到新網址：六區、待畫的圖、報告清單、圖的單張頁都已併進設計。 */
export function redirect(route: string): string | null {
  const [head, ...rest] = route.split("/")
  if (head === "progress") return ["req", "progress", ...rest].join("/")
  if (head === "trace") return ["req", "trace", ...rest].join("/")
  if (/^d-\d+$/.test(head)) { const x = designOf(head); return x ? `design/${x.id}/${head}` : "home" }
  if (head === "report" && rest[0] === "atlas") return "atlas"
  if (head === "report" && rest[0]) { const x = designOf(rest[0]); return x ? `design/${x.id}/r-${rest[0]}` : "home" }
  if (/^s[1-6]$/.test(head) || head === "gaps" || head === "reports") {
    const d = rest.find((x) => /^d-\d+$/.test(x))
    return d ? redirect(d) : "home"
  }
  return null
}

/** 把網址的 hash 解析成要顯示的頁、側邊選單要亮哪一項、路徑導覽。 */
export function resolve(route: string): Resolved {
  const [head, sub, third] = route.split("/")
  const label = (id: string) => [...MAIN_NAV, ...REF_NAV].find((n) => n.id === id)?.label ?? id
  if (head === "design" && sub) { const x = designs.find((d) => d.id === sub); if (x) return { kind: "design", nav: `design/${x.id}`, sub, third, crumbs: [["設計", "#home"], [x.name]] } }
  if (head === "feature" && sub) return { kind: "feature", nav: "req", sub, crumbs: [[label("req"), `#req/trace/${sub}`], [sub]] }
  if (head === "req") return { kind: "req", nav: "req", sub, third, crumbs: [[label("req")]] }
  if (head === "atlas") return { kind: "atlas", nav: "atlas", sub, crumbs: [[label("atlas")]] }
  if (head === "search" || head === "guide") return { kind: head, nav: head, crumbs: [[label(head)]] }
  return { kind: "home", nav: "home", crumbs: [[label("home")]] }
}
