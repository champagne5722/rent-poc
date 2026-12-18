// 列表的唯一規格。需求、六區、待畫的圖都用這一個元件：
// 工具列（視角、篩選、數量、存成視角、顯示）、列表／看板／圖庫三種檢視、分組、子項目、側邊詳情、預存視角。
// 每一頁只給一份 ListSchema（資料長什麼樣），不自己排版。要改列表的長相或行為，只改這個檔。
import { useEffect, useMemo, useState, type ReactNode } from "react"
import { BookmarkPlus, ChevronRight, Images, LayoutGrid, List, MoreHorizontal, Pencil, RotateCcw, Trash2, X } from "lucide-react"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Input } from "@/components/ui/input"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { Switch } from "@/components/ui/switch"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"
import type { FilterField } from "@/components/reui/filters/filters"
import { createFilterQuery, FilterBar, matches, type FilterQuery } from "./filters"
import { Count, DisplayMenu, DisplayRow, DisplaySection, EmptyState, GROUP_ROW, LIST_ROW, Peek, Toolbar, ViewTabs, selectInHash } from "./layout"
import { StatusIcon } from "./StatusIcon"
import { Tag } from "./Tag"

/* ---------- 規格 ---------- */

export type Mode = "list" | "board" | "gallery"
export type Size = "l" | "m" | "s"
export type Display = { mode: Mode; group: string; order: string; sub: boolean; empty: boolean; fields: string[]; size?: Size }
/** 圖庫的卡片大小：每列幾張（依視窗寬度遞增）。預設中，寬螢幕每列 5 張。 */
const GALLERY_COLS: Record<Size, string> = {
  l: "sm:grid-cols-2 xl:grid-cols-3",
  m: "grid-cols-2 md:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5",
  s: "grid-cols-3 md:grid-cols-4 lg:grid-cols-6 xl:grid-cols-7",
}
const SIZE_ZH: Record<Size, string> = { l: "大", m: "中", s: "小" }
export type Snapshot = { name?: string; display: Partial<Display>; query?: FilterQuery }
/** 預存視角。builtin 由頁面定義，不能改名或刪；summary 為真時在列表上方顯示頁面給的摘要（例如 KPI）。 */
export type SavedView = Snapshot & { id: string; name: string; builtin?: boolean; summary?: boolean }

/** 一列底下的子項目（例如功能底下的規格票）。 */
export type SubRow = { key: string; code: string; title: string; href?: string; tag?: string }

/** 分組方式。keys 決定分組順序；icon、label、note 決定分組標題列的樣子。 */
export type Grouping<T> = { label: string; keys: string[]; keyOf: (t: T) => string; label_?: (k: string) => string; icon?: (k: string) => ReactNode; note?: (k: string) => string | undefined }

export type ListSchema<T> = {
  /** 網址開頭與 localStorage 的鍵，例如 req、s1、gaps。網址是 #<scope>/<視角>/<選到的 id>。 */
  scope: string
  /** 數量的單位，例如「個功能」「張圖」。 */
  noun: string
  items: T[]
  views: SavedView[]
  modes: Mode[]
  /** 不給的欄位用預設值。 */
  defaults: Display
  /** 顯示面板能開關的欄位。id、status 兩個是每一列固定的左側欄位，其他由 labels／meta 依 fields 自行決定要不要畫。 */
  fields: Record<string, string>
  groups: Record<string, Grouping<T>>
  orders: Record<string, { label: string; cmp: (a: T, b: T) => number }>
  filters: FilterField[]
  /** 篩選取值：select 欄位回字串，text 欄位回要搜尋的整段文字。 */
  get: (t: T, field: string) => string
  id: (t: T) => string
  code: (t: T) => string
  status: (t: T) => string | undefined
  title: (t: T) => string
  /** 只在看板與圖庫卡片上出現的說明。 */
  desc?: (t: T) => string | undefined
  /** 列右側的標籤（Tag），has 用來判斷欄位是否開啟，group 是目前的分組（同分組的標籤不必再顯示）。 */
  labels?: (t: T, has: (f: string) => boolean, group: string) => ReactNode
  /** 列最右側的次要資訊，例如數量或日期。 */
  meta?: (t: T, has: (f: string) => boolean) => ReactNode
  /** 卡片底部的額外內容（例如進度條），只在看板出現。 */
  cardFoot?: (t: T) => ReactNode
  children?: (t: T) => SubRow[]
  /** 子項目開關的文字，例如「顯示子項目（規格票）」。 */
  childrenLabel?: string
  thumb?: (t: T) => ReactNode
  peek: { title: (t: T) => string; fullHref: (t: T) => string; render: (t: T) => ReactNode }
  /** 視角的 summary 為真時，顯示在工具列下方。 */
  summary?: ReactNode
  /** 工具列下方的狀態提示（例如資料讀取中）。 */
  notice?: ReactNode
}

/* ---------- 預存視角 ---------- */

function useViews(scope: string, builtin: SavedView[]) {
  const key = `km-${scope}-views`
  const [custom, setCustom] = useState<SavedView[]>(() => { try { return JSON.parse(localStorage.getItem(key) ?? "[]") } catch { return [] } })
  const write = (v: SavedView[]) => { setCustom(v); localStorage.setItem(key, JSON.stringify(v)) }
  return {
    // 舊版存的 kpi 欄位視同 summary。
    all: [...builtin, ...custom.map((v) => ({ ...v, summary: v.summary ?? (v as { kpi?: boolean }).kpi }))],
    add: (s: Omit<SavedView, "id">) => { const id = `v${Date.now().toString(36)}`; write([...custom, { ...s, id }]); return id },
    rename: (id: string, name: string) => write(custom.map((v) => (v.id === id ? { ...v, name } : v))),
    remove: (id: string) => { write(custom.filter((v) => v.id !== id)); localStorage.removeItem(`km-${scope}/${id}`) },
  }
}

function SaveView({ onSave }: { onSave: (name: string) => void }) {
  const [name, setName] = useState("")
  const [open, setOpen] = useState(false)
  const submit = () => { if (!name.trim()) return; onSave(name.trim()); setName(""); setOpen(false) }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild><Button variant="ghost" size="sm" className="text-muted-foreground"><BookmarkPlus />存成視角</Button></PopoverTrigger>
      <PopoverContent align="end" className="w-72 p-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); submit() }}>
          <Input autoFocus value={name} onChange={(e) => setName(e.target.value)} placeholder="視角名稱" aria-label="視角名稱" />
          <Button type="submit" size="sm" disabled={!name.trim()}>儲存</Button>
        </form>
        <p className="mt-2 text-xs text-muted-foreground">會存下目前的檢視方式、篩選、分組、排序與欄位，只存在這個瀏覽器。</p>
      </PopoverContent>
    </Popover>
  )
}

function ViewMenu({ view, onRename, onRemove }: { view: SavedView; onRename: (n: string) => void; onRemove: () => void }) {
  const [name, setName] = useState(view.name)
  if (view.builtin) return null
  return (
    <Popover onOpenChange={(o) => o && setName(view.name)}>
      <PopoverTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`${view.name} 的選項`} className="text-muted-foreground"><MoreHorizontal /></Button></PopoverTrigger>
      <PopoverContent align="start" className="w-72 space-y-3 p-3">
        <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); if (name.trim()) onRename(name.trim()) }}>
          <Input value={name} onChange={(e) => setName(e.target.value)} aria-label="視角名稱" />
          <Button type="submit" size="sm" variant="outline" disabled={!name.trim()}><Pencil />改名</Button>
        </form>
        <Button variant="destructive" size="sm" className="w-full" onClick={onRemove}><Trash2 />刪除這個視角</Button>
      </PopoverContent>
    </Popover>
  )
}

/* ---------- 顯示面板 ---------- */

const MODE: Record<Mode, { label: string; icon: ReactNode }> = {
  list: { label: "列表", icon: <List /> },
  board: { label: "看板", icon: <LayoutGrid /> },
  gallery: { label: "圖庫", icon: <Images /> },
}

function DisplayPanel<T>({ s, d, set }: { s: ListSchema<T>; d: Display; set: (p: Partial<Display>) => void }) {
  const sel = (v: string, opts: Record<string, string>, on: (v: string) => void) => (
    <Select value={v} onValueChange={on}>
      <SelectTrigger size="sm" className="w-32"><SelectValue /></SelectTrigger>
      <SelectContent>{Object.keys(opts).map((k) => <SelectItem key={k} value={k}>{opts[k]}</SelectItem>)}</SelectContent>
    </Select>
  )
  const groupOpts = Object.fromEntries([...Object.entries(s.groups).map(([k, g]) => [k, g.label]), ...(d.mode === "board" ? [] : [["none", "不分組"]])])
  return (
    <>
      {s.modes.length > 1 && (
        <DisplaySection>
          <ToggleGroup type="single" variant="outline" value={d.mode} onValueChange={(v) => v && set({ mode: v as Mode })} className="w-full">
            {s.modes.map((m) => <ToggleGroupItem key={m} value={m} className="flex-1">{MODE[m].icon}{MODE[m].label}</ToggleGroupItem>)}
          </ToggleGroup>
        </DisplaySection>
      )}
      {d.mode === "gallery" && (
        <DisplaySection>
          <DisplayRow label="卡片大小">
            <ToggleGroup type="single" variant="outline" size="sm" value={d.size ?? "m"} onValueChange={(v) => v && set({ size: v as Size })}>
              {(Object.keys(SIZE_ZH) as Size[]).map((k) => <ToggleGroupItem key={k} value={k} className="px-3">{SIZE_ZH[k]}</ToggleGroupItem>)}
            </ToggleGroup>
          </DisplayRow>
        </DisplaySection>
      )}
      <DisplaySection>
        <DisplayRow label="分組">{sel(d.group, groupOpts, (v) => set({ group: v }))}</DisplayRow>
        <DisplayRow label="排序">{sel(d.order, Object.fromEntries(Object.entries(s.orders).map(([k, o]) => [k, o.label])), (v) => set({ order: v }))}</DisplayRow>
      </DisplaySection>
      <DisplaySection>
        {s.children && <DisplayRow label={s.childrenLabel ?? "顯示子項目"}><Switch size="sm" checked={d.sub} onCheckedChange={(v) => set({ sub: v })} /></DisplayRow>}
        <DisplayRow label="顯示空的分組"><Switch size="sm" checked={d.empty} onCheckedChange={(v) => set({ empty: v })} /></DisplayRow>
      </DisplaySection>
      <DisplaySection title="顯示欄位">
        <ToggleGroup type="multiple" variant="outline" size="sm" spacing={1} value={d.fields} onValueChange={(v) => set({ fields: v })} className="flex-wrap justify-start">
          {Object.entries(s.fields).map(([k, label]) => <ToggleGroupItem key={k} value={k} className="data-[state=on]:bg-accent">{label}</ToggleGroupItem>)}
        </ToggleGroup>
      </DisplaySection>
    </>
  )
}

/* ---------- 列表本體 ---------- */

/** 一個列表頁的全部內容（頂部列的說明另由頁面用 PageChrome 放）。 */
export function Explorer<T>({ s, viewId, selected }: { s: ListSchema<T>; viewId?: string; selected?: string }) {
  const views = useViews(s.scope, s.views)
  const view = views.all.find((v) => v.id === viewId) ?? s.views[0]
  const go = (id: string) => { location.hash = `#${s.scope}/${id}` }
  return (
    <ExplorerBody key={view.id} s={s} view={view} selected={selected}
      tabs={
        <div className="flex items-center gap-0.5">
          <ViewTabs value={view.id} onChange={go} items={views.all.map((v) => ({ value: v.id, label: v.name }))} />
          <ViewMenu view={view} onRename={(n) => views.rename(view.id, n)} onRemove={() => { views.remove(view.id); go(s.views[0].id) }} />
        </div>
      }
      onSave={(snap) => go(views.add({ ...snap, name: snap.name ?? "新視角", summary: view.summary }))} />
  )
}

function ExplorerBody<T>({ s, view, selected, tabs, onSave }: { s: ListSchema<T>; view: SavedView; selected?: string; tabs: ReactNode; onSave: (s: Snapshot) => void }) {
  const base = `${s.scope}/${view.id}`
  // 目前的調整存在 km-<scope>/<視角>，下次打開還原；「回到預設」會清掉。
  const saved = (() => { try { return JSON.parse(localStorage.getItem(`km-${base}`) ?? "null") as Snapshot | null } catch { return null } })()
  const init = (): Display => normalize({ ...s.defaults, ...view.display, ...saved?.display })
  const normalize = (n: Display): Display => {
    if (!s.modes.includes(n.mode)) n.mode = s.modes[0]
    if (n.group !== "none" && !s.groups[n.group]) n.group = Object.keys(s.groups)[0]
    if (n.mode === "board" && n.group === "none") n.group = Object.keys(s.groups)[0]
    if (!s.orders[n.order]) n.order = Object.keys(s.orders)[0]
    n.fields = n.fields.filter((f) => f in s.fields)
    return n
  }
  const [d, setD] = useState<Display>(init)
  const [query, setQuery] = useState<FilterQuery>(() => saved?.query ?? view.query ?? createFilterQuery())
  const set = (p: Partial<Display>) => setD((o) => normalize({ ...o, ...p }))
  useEffect(() => { localStorage.setItem(`km-${base}`, JSON.stringify({ display: d, query })) }, [d, query, base])
  const reset = () => { localStorage.removeItem(`km-${base}`); setD(normalize({ ...s.defaults, ...view.display })); setQuery(view.query ?? createFilterQuery()) }
  const [closed, setClosed] = useState<Set<string>>(new Set())
  const toggle = (k: string) => setClosed((x) => { const n = new Set(x); if (n.has(k)) n.delete(k); else n.add(k); return n })
  const pick = (id: string | null) => selectInHash(base, id)
  const clear = () => setQuery(createFilterQuery())

  const has = (f: string) => d.fields.includes(f)
  const order = s.orders[d.order]
  const shown = useMemo(() => s.items.filter((t) => matches(query, (k) => s.get(t, k))).sort(order.cmp), [s.items, query, order]) // eslint-disable-line react-hooks/exhaustive-deps
  const g = d.group === "none" ? undefined : s.groups[d.group]
  const groups = (g ? g.keys : ["全部"]).map((k) => ({ k, items: g ? shown.filter((t) => g.keyOf(t) === k) : shown })).filter((x) => d.empty || x.items.length)
  const gLabel = (k: string) => g?.label_?.(k) ?? k
  const sel = s.items.find((t) => s.id(t) === selected)
  const isSel = (t: T) => s.id(t) === selected

  const head = (k: string, n: number) => <>{g?.icon?.(k)}<span className="font-medium">{gLabel(k)}</span><span className="text-muted-foreground tabular-nums">{n}</span></>
  const cardTop = (t: T) => (
    <div className="flex items-center gap-2 text-xs text-muted-foreground">
      {has("id") && <span className="font-mono">{s.code(t)}</span>}
      {has("status") && !(d.mode === "board" && d.group === "status") && <StatusIcon s={s.status(t)} />}
    </div>
  )
  const cardBody = (t: T) => {
    const subs = d.sub && s.children ? s.children(t).filter((x) => x.href) : []
    return <>
      {cardTop(t)}
      <div className="mt-1 font-medium leading-snug">{s.title(t)}</div>
      {s.desc?.(t) && <p className="mt-1 line-clamp-2 text-sm text-muted-foreground">{s.desc(t)}</p>}
      <div className="mt-2 flex flex-wrap items-center gap-1.5">{s.labels?.(t, has, d.group)}<span className="ml-auto">{s.meta?.(t, has)}</span></div>
      {s.cardFoot?.(t)}
      {subs.length > 0 && (
        <ul className="mt-2 space-y-1 border-t pt-2 text-xs text-muted-foreground">
          {subs.map((x) => <li key={x.key} className="flex items-center gap-2"><span className="font-mono">{x.code}</span><span className="min-w-0 flex-1 truncate">{x.title}</span>{x.tag && <Tag>{x.tag}</Tag>}</li>)}
        </ul>
      )}
    </>
  }

  const list = (
    <div className="flex-1">
      {groups.map(({ k, items }) => (
        <Collapsible key={k} open={!closed.has(k)} onOpenChange={() => toggle(k)}>
          {g && (
            <CollapsibleTrigger className={`group/g ${GROUP_ROW}`}>
              <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]/g:rotate-90" />
              {head(k, items.length)}
              {g.note?.(k) && <span className="hidden truncate text-xs text-muted-foreground md:inline">{g.note(k)}</span>}
            </CollapsibleTrigger>
          )}
          <CollapsibleContent>
            {items.map((t) => {
              const subs = d.sub && s.children ? s.children(t) : []
              return (
                <div key={s.id(t)}>
                  <button data-peek-row onClick={() => pick(s.id(t))} aria-current={isSel(t) || undefined} className={`${LIST_ROW} h-11 ${isSel(t) ? "bg-accent" : ""}`}>
                    {has("id") && <span className="w-10 shrink-0 font-mono text-xs text-muted-foreground">{s.code(t)}</span>}
                    {has("status") && <StatusIcon s={s.status(t)} />}
                    <span className="min-w-0 flex-1 truncate font-medium">{s.title(t)}</span>
                    <span className="hidden items-center gap-1.5 md:flex">{s.labels?.(t, has, d.group)}</span>
                    <span className="hidden sm:flex">{s.meta?.(t, has)}</span>
                  </button>
                  {subs.map((x, i) => (
                    <a key={x.key} href={x.href} target="_blank" rel="noopener" className={`${LIST_ROW} relative h-9 pl-[3.75rem] text-muted-foreground sm:pl-[4.25rem]`}>
                      <span aria-hidden className={`absolute top-0 left-[2.85rem] w-px bg-border sm:left-[3.35rem] ${i === subs.length - 1 ? "h-1/2" : "h-full"}`} />
                      <span aria-hidden className="absolute top-1/2 left-[2.85rem] h-px w-2.5 bg-border sm:left-[3.35rem]" />
                      <span className="w-12 shrink-0 font-mono text-xs">{x.code}</span>
                      <span className="min-w-0 flex-1 truncate text-foreground/90">{x.title}</span>
                      {x.tag && <Tag>{x.tag}</Tag>}
                    </a>
                  ))}
                </div>
              )
            })}
            {!items.length && <p className="border-b px-12 py-3 text-xs text-muted-foreground">沒有項目</p>}
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  )

  const board = (
    <div className="flex flex-1 gap-3 overflow-x-auto p-4 sm:p-6">
      {groups.map(({ k, items }) => (
        <section key={k} className="flex w-72 shrink-0 flex-col rounded-xl bg-muted/50">
          <header className="flex items-center gap-2 px-3 py-2 text-sm">{head(k, items.length)}</header>
          <div className="flex flex-col gap-2 px-2 pb-2">
            {items.map((t) => (
              <button data-peek-row key={s.id(t)} onClick={() => pick(s.id(t))} className={`rounded-lg border bg-card p-3 text-left text-sm shadow-xs hover:border-foreground/20 ${isSel(t) ? "border-foreground/40" : ""}`}>
                {cardBody(t)}
              </button>
            ))}
          </div>
        </section>
      ))}
    </div>
  )

  const size = d.size ?? "m"
  const galleryGrid = (items: T[]) => (
    <div className={`grid p-4 sm:p-6 ${size === "l" ? "gap-4" : "gap-3"} ${GALLERY_COLS[size]}`}>
      {items.map((t) => (
        <button key={s.id(t)} data-peek-row onClick={() => pick(s.id(t))} className="group rounded-xl text-left">
          <Card className={`h-full gap-0 py-0 transition-shadow group-hover:ring-foreground/25 ${isSel(t) ? "ring-foreground/40" : ""}`}>
            {s.thumb && <div className="aspect-[16/10] w-full overflow-hidden border-b bg-white">{s.thumb(t)}</div>}
            <CardContent className={`flex flex-1 flex-col text-sm ${size === "l" ? "py-3" : "px-3 py-2.5"}`}>{size === "s" ? <>{cardTop(t)}<div className="mt-1 line-clamp-2 font-medium leading-snug">{s.title(t)}</div></> : cardBody(t)}</CardContent>
          </Card>
        </button>
      ))}
    </div>
  )
  const gallery = (
    <div className="flex-1">
      {groups.map(({ k, items }) => (
        <Collapsible key={k} open={!closed.has(k)} onOpenChange={() => toggle(k)}>
          {g && (
            <CollapsibleTrigger className={`group/g ${GROUP_ROW}`}>
              <ChevronRight className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]/g:rotate-90" />
              {head(k, items.length)}
            </CollapsibleTrigger>
          )}
          <CollapsibleContent>{items.length ? galleryGrid(items) : <p className="border-b px-12 py-3 text-xs text-muted-foreground">沒有項目</p>}</CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  )

  return (
    <div className="flex min-h-full flex-col">
      <Toolbar right={<>
        <Count shown={shown.length} total={s.items.length} />
        <SaveView onSave={(name) => onSave({ name, display: d, query })} />
        <DisplayMenu>
          <DisplayPanel s={s} d={d} set={set} />
          <DisplaySection><Button variant="ghost" size="sm" className="w-full justify-start text-muted-foreground" onClick={reset}><RotateCcw />回到這個視角的預設</Button></DisplaySection>
        </DisplayMenu>
      </>}>
        {tabs}
        <FilterBar fields={s.filters} query={query} onChange={setQuery} />
      </Toolbar>
      {view.summary && s.summary}
      {s.notice}
      {!shown.length
        ? <EmptyState title="沒有符合條件的項目" desc={`${s.items.length} ${s.noun}被篩選隱藏`} action={<Button variant="outline" size="sm" onClick={clear}>清除篩選<X /></Button>} />
        : d.mode === "list" ? list : d.mode === "board" ? board : gallery}
      <Peek open={!!sel} onClose={() => pick(null)} code={sel ? s.code(sel) : undefined} title={sel ? s.peek.title(sel) : undefined} fullHref={sel ? s.peek.fullHref(sel) : undefined}>
        {sel && s.peek.render(sel)}
      </Peek>
    </div>
  )
}
