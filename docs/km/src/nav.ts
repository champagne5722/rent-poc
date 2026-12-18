// 路由與導覽的唯一來源：側邊欄、麵包屑、星號（我的最愛）都讀這裡。新增頁面時先在這裡加一筆。
import { BookOpen, ChartNoAxesColumn, Compass, FileText, GitFork, Home, Inbox, Layers, Network, Route, Search, Workflow, type LucideIcon } from "lucide-react"
import { pages, sections } from "@/data"
import reports from "@/reports.json"

export const SECTION_ICON: Record<string, LucideIcon> = { Compass, Network, Layers, Route, GitFork, Workflow }

export type NavItem = { id: string; label: string; icon: LucideIcon; group: "main" | "sections" | "ref"; badge?: number }
export const NAV: NavItem[] = [
  { id: "search", label: "搜尋", icon: Search, group: "main" },
  { id: "home", label: "總覽", icon: Home, group: "main" },
  { id: "gaps", label: "待畫的圖", icon: Inbox, group: "main", badge: pages.filter((p) => p.status === "待畫").length },
  { id: "req", label: "需求", icon: ChartNoAxesColumn, group: "main" },
  { id: "reports", label: "報告", icon: FileText, group: "main", badge: reports.reports.filter((r) => r.status === "現行").length },
  ...sections.map((s) => ({ id: s.id, label: s.name, icon: SECTION_ICON[s.icon], group: "sections" as const, badge: pages.filter((p) => p.section === s.id).length })),
  { id: "guide", label: "每種圖擅長什麼", icon: BookOpen, group: "ref" },
]

export type Resolved = { kind: "home" | "gaps" | "req" | "guide" | "section" | "diagram" | "feature" | "search" | "reports" | "report"; nav: string; crumbs: [string, string?][]; sub?: string; third?: string }

/** 舊網址轉到新網址。 */
export function redirect(route: string): string | null {
  const [head, ...rest] = route.split("/")
  if (head === "progress") return ["req", "progress", ...rest].join("/")
  if (head === "trace") return ["req", "trace", ...rest].join("/")
  // 六區與待畫的圖改成和需求頁同一套網址 #<區>/<視角>/<圖>，舊的 #s3/d-01 補上預設視角。
  if ((head === "gaps" || sections.some((s) => s.id === head)) && rest[0] && pages.some((p) => p.id === rest[0])) return [head, "all", ...rest].join("/")
  return null
}

/** 把網址的 hash 解析成要顯示的頁、側邊欄要亮哪一項、麵包屑。列表頁的 sub 是視角，third 是選到的項目。 */
export function resolve(route: string): Resolved {
  const [head, sub, third] = route.split("/")
  const label = (id: string) => NAV.find((n) => n.id === id)?.label ?? id
  const page = pages.find((p) => p.id === route)
  if (page) { const s = sections.find((x) => x.id === page.section)!; return { kind: "diagram", nav: s.id, sub: page.id, crumbs: [[`${s.no}. ${s.name}`, `#${s.id}`], [page.code ? `${page.code} ${page.name}` : page.name]] } }
  if (sections.some((s) => s.id === head)) { const s = sections.find((x) => x.id === head)!; return { kind: "section", nav: head, sub, third, crumbs: [[`${s.no}. ${s.name}`]] } }
  if (head === "feature" && sub) return { kind: "feature", nav: "req", sub, crumbs: [[label("req"), `#req/trace/${sub}`], [sub]] }
  if (head === "report" && sub) { const t = reports.reports.find((r) => r.id === sub)?.title ?? sub; return { kind: "report", nav: "reports", sub, crumbs: [[label("reports"), "#reports"], [t]] } }
  if (head === "reports") return { kind: "reports", nav: "reports", sub, third, crumbs: [[label("reports")]] }
  if (head === "search") return { kind: "search", nav: "search", crumbs: [[label("search")]] }
  if (head === "req") return { kind: "req", nav: "req", sub, third, crumbs: [[label("req")]] }
  if (head === "gaps" || head === "guide") return { kind: head, nav: head, sub, third, crumbs: [[label(head)]] }
  return { kind: "home", nav: "home", crumbs: [[label("home")]] }
}
