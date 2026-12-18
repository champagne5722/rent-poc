// 頁面骨架。每一頁只用這裡的元件排版，不自己寫外框、間距或標題樣式。
// 版面照 Linear：頂部列放麵包屑與星號（在 App.tsx），頁面說明、資料時間與動作經 PageChrome 放進頂部列右側；
// 頁面本身從工具列開始，沒有大標題。
import { useEffect, useState, type ReactNode } from "react"
import { createPortal } from "react-dom"
import { Info, Maximize2, SlidersHorizontal, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardAction, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card"
import { Empty, EmptyContent, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/ui/empty"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Progress } from "@/components/ui/progress"
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from "@/components/ui/sheet"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip"

export const CHROME_SLOT = "page-chrome"

/** 把頁面的說明、資料時間與動作放進頂部列（麵包屑右邊）。 */
export function PageChrome({ desc, meta, actions }: { desc?: ReactNode; meta?: ReactNode; actions?: ReactNode }) {
  const [el, setEl] = useState<HTMLElement | null>(null)
  useEffect(() => setEl(document.getElementById(CHROME_SLOT)), [])
  if (!el) return null
  return createPortal(
    <>
      {desc && (
        <Tooltip>
          <TooltipTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="這一頁在做什麼" className="text-muted-foreground"><Info /></Button></TooltipTrigger>
          <TooltipContent side="bottom" className="max-w-sm">{desc}</TooltipContent>
        </Tooltip>
      )}
      <span className="flex-1" />
      {meta && <span className="hidden text-xs text-muted-foreground md:inline">{meta}</span>}
      {actions}
    </>,
    el,
  )
}

/** 內容區的固定留白。 */
export function Body({ children }: { children: ReactNode }) {
  return <div className="space-y-6 px-4 py-5 sm:px-6">{children}</div>
}

/** 工具列：左邊快速檢視與篩選，右邊數量與顯示面板。每個列表頁的第一列。 */
export function Toolbar({ children, right }: { children?: ReactNode; right?: ReactNode }) {
  return (
    <div className="flex min-h-12 flex-wrap items-center gap-2 border-b px-4 py-2 sm:px-6">
      {children}
      <div className="ml-auto flex items-center gap-1.5">{right}</div>
    </div>
  )
}

export function Count({ shown, total }: { shown: number; total: number }) {
  return <span className="mr-1 text-xs text-muted-foreground tabular-nums">{shown} / {total}</span>
}

/** 快速檢視（全部／進行中／Backlog 這類）。 */
export function ViewTabs<K extends string>({ value, onChange, items }: { value: K; onChange: (v: K) => void; items: { value: K; label: string; count?: number }[] }) {
  return (
    <ToggleGroup type="single" value={value} onValueChange={(v) => v && onChange(v as K)} size="sm" spacing={1}>
      {items.map((t) => <ToggleGroupItem key={t.value} value={t.value} className="px-3 data-[state=on]:bg-accent">{t.label}{t.count != null && <span className="text-muted-foreground tabular-nums">{t.count}</span>}</ToggleGroupItem>)}
    </ToggleGroup>
  )
}

/** 「顯示」面板：列表或看板、分組、排序、欄位。 */
export function DisplayMenu({ children }: { children: ReactNode }) {
  return (
    <Popover>
      <PopoverTrigger asChild><Button variant="outline" size="sm"><SlidersHorizontal />顯示</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-80 p-3">{children}</PopoverContent>
    </Popover>
  )
}
export function DisplayRow({ label, children }: { label: string; children: ReactNode }) {
  return <div className="flex items-center justify-between gap-3 py-1.5 text-sm"><span className="text-muted-foreground">{label}</span>{children}</div>
}
export function DisplaySection({ children, title }: { children: ReactNode; title?: string }) {
  return <div className="border-b py-2 first:pt-0 last:border-b-0 last:pb-0">{title && <div className="mb-2 text-sm text-muted-foreground">{title}</div>}{children}</div>
}

/** 列表的分組標題列（可收合的那一列）。 */
export const GROUP_ROW = "flex w-full items-center gap-2 border-b bg-muted/50 px-4 py-2 text-left text-sm hover:bg-muted sm:px-6"
/** 列表的一列。點了開側邊詳情的列要加 data-peek-row。 */
export const LIST_ROW = "flex w-full items-center gap-3 border-b px-4 text-left text-sm hover:bg-accent/60 sm:px-6"

/** 側邊詳情面板：列表保持可見，點別列直接換內容。 */
export function Peek({ open, onClose, code, title, fullHref, children }: { open: boolean; onClose: () => void; code?: string; title?: string; fullHref?: string; children: ReactNode }) {
  return (
    <Sheet modal={false} open={open} onOpenChange={(o) => { if (!o) onClose() }}>
      <SheetContent side="right" showCloseButton={false}
        onInteractOutside={(e) => { if ((e.target as HTMLElement).closest?.("main [data-peek-row]")) e.preventDefault() }}
        className="w-full gap-0 p-0 shadow-2xl data-[side=right]:w-[min(56rem,100vw)] data-[side=right]:sm:max-w-[min(56rem,100vw)] md:data-[side=right]:w-[min(56rem,72vw)]">
        <div className="flex h-12 shrink-0 items-center gap-2 border-b px-4">
          {code && <span className="font-mono text-xs text-muted-foreground">{code}</span>}
          <SheetTitle className="min-w-0 flex-1 truncate text-sm font-medium">{title}</SheetTitle>
          {fullHref && <Button asChild variant="outline" size="sm"><a href={fullHref}><Maximize2 />開啟完整頁</a></Button>}
          <SheetClose asChild><Button variant="ghost" size="icon-sm" aria-label="關閉"><X /></Button></SheetClose>
        </div>
        <SheetDescription className="sr-only">詳情</SheetDescription>
        <div className="min-h-0 flex-1 overflow-y-auto p-6">{children}</div>
      </SheetContent>
    </Sheet>
  )
}

/** 詳情的兩欄：主欄內容、右欄屬性。側邊面板與完整頁共用。 */
export function DetailLayout({ children, props, full }: { children: ReactNode; props: ReactNode; full?: boolean }) {
  return <div className={`grid gap-8 ${full ? "lg:grid-cols-[minmax(0,1fr)_16rem]" : "md:grid-cols-[minmax(0,1fr)_14rem]"}`}><article className="min-w-0 space-y-7">{children}</article>{props}</div>
}
/** 詳情開頭的標題（只在側邊面板顯示；完整頁的標題在頂部列）。 */
export function DetailTitle({ title, sub }: { title: ReactNode; sub?: ReactNode }) {
  return <div><h1 className="text-xl font-semibold leading-snug">{title}</h1>{sub && <div className="mt-2 text-sm text-muted-foreground">{sub}</div>}</div>
}
export function Props({ children, note }: { children: ReactNode; note?: ReactNode }) {
  return (
    <aside className="h-fit space-y-1 md:border-l md:pl-5">
      <div className="mb-1 text-xs font-medium text-muted-foreground">屬性</div>
      {children}
      {note && <div className="pt-3 text-xs text-muted-foreground">{note}</div>}
    </aside>
  )
}
export function Prop({ k, children }: { k: string; children: ReactNode }) {
  return <div className="grid grid-cols-[4.5rem_1fr] items-start gap-2 py-1.5 text-sm"><span className="text-muted-foreground">{k}</span><span className="min-w-0">{children}</span></div>
}
/** 詳情主欄的一節。 */
export function Section({ title, action, children }: { title: ReactNode; action?: ReactNode; children: ReactNode }) {
  return <section><div className="mb-2 flex items-center justify-between gap-2"><h3 className="text-sm font-semibold">{title}</h3>{action}</div>{children}</section>
}

/** KPI 卡。 */
export function Kpi({ label, value, hint, href }: { label: string; value: ReactNode; hint?: ReactNode; href?: string }) {
  const card = (
    <Card size="sm" className="h-full">
      <CardHeader><CardDescription>{label}</CardDescription><CardTitle className="text-2xl tabular-nums">{value}</CardTitle></CardHeader>
      {hint && <CardContent className="text-xs text-muted-foreground">{hint}</CardContent>}
    </Card>
  )
  return href ? <a href={href} className="block rounded-xl transition-opacity hover:opacity-80">{card}</a> : card
}
export function KpiRow({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{children}</div>
}
/** 「分子 / 分母」的數字。 */
export function Fraction({ a, b }: { a: ReactNode; b: ReactNode }) {
  return <>{a}<span className="text-base font-normal text-muted-foreground"> / {b}</span></>
}

/** 卡片區塊：標題、說明、右上角動作。flush 時內容貼齊卡片邊（給列表與表格）。 */
export function Panel({ title, desc, action, children, flush }: { title: ReactNode; desc?: ReactNode; action?: ReactNode; children: ReactNode; flush?: boolean }) {
  return (
    <Card className={flush ? "gap-0 overflow-hidden pb-0" : ""}>
      <CardHeader className={flush ? "border-b" : ""}><CardTitle>{title}</CardTitle>{desc && <CardDescription>{desc}</CardDescription>}{action && <CardAction>{action}</CardAction>}</CardHeader>
      <CardContent className={flush ? "px-0" : ""}>{children}</CardContent>
    </Card>
  )
}

/** 進度條加文字。 */
export function Meter({ done, total, unit }: { done: number; total: number; unit: string }) {
  return <div className="flex items-center gap-2 text-xs text-muted-foreground"><Progress value={total ? (done / total) * 100 : 0} className="flex-1" /><span className="shrink-0 tabular-nums">{done}/{total} {unit}</span></div>
}

/** 空狀態，篩選後沒結果時用。 */
export function EmptyState({ title, desc, action }: { title: string; desc?: ReactNode; action?: ReactNode }) {
  return (
    <Empty className="py-16">
      <EmptyHeader><EmptyTitle>{title}</EmptyTitle>{desc && <EmptyDescription>{desc}</EmptyDescription>}</EmptyHeader>
      {action && <EmptyContent>{action}</EmptyContent>}
    </Empty>
  )
}

/** 用網址記住選到的那一列，例如 #req/trace/F05、#s3/d-01。 */
export function selectInHash(base: string, id: string | null) {
  history.replaceState(null, "", id ? `#${base}/${id}` : `#${base}`)
  dispatchEvent(new HashChangeEvent("hashchange"))
}
