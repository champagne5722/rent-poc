// 兩頁樣本的共用版面：頁首一列、要處理的事與要留意固定在分頁上面、內容分頁、右邊一張經過。
// 元件全部是官方的（official/ui），這裡只排版。和 DESIGN.md 不同的地方列在「兩頁樣本-說明.md」。
import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon, CircleCheckIcon, EllipsisIcon, TriangleAlertIcon } from 'lucide-react';
import Link from 'next/link';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Alert, AlertDescription, AlertTitle } from '@/components/reui/official/ui/alert';
import { Badge } from '@/components/reui/official/ui/badge';
import { Button } from '@/components/reui/official/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/reui/official/ui/card';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/official/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemGroup, ItemMedia } from '@/components/reui/official/ui/item';
import { Separator } from '@/components/reui/official/ui/separator';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/official/ui/tabs';
import { Grid } from './content';
import { ActButton, LIST, Notice, SIDEBAR, startAct, useUi, type Act, type Status } from './ui';

/* ---------- 一列的動作 ---------- */
/** 一列收起來的動作。acts 用完整的名稱（給報讀器），more 只寫動作。 */
export function RowMenu({ name, acts = [], more = [] }: { name: string; acts?: readonly (Act | null | undefined | false)[]; more?: readonly Act[] }) {
  const ui = useUi();
  const trigger = useRef<HTMLButtonElement>(null);
  const picked = useRef<Act | null>(null);
  const named = acts.filter((a): a is Act => !!a);
  if (!named.length && !more.length) return null;
  const item = (a: Act, full: boolean) => (
    <DropdownMenuItem key={a.name ?? a.label} disabled={!!a.off} aria-label={full ? a.name : undefined} onSelect={() => (picked.current = a)}>
      <div className="flex max-w-xs flex-col">
        {a.label}
        {a.off && <span className="wrap-anywhere whitespace-normal">{a.off}</span>}
      </div>
    </DropdownMenuItem>
  );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button ref={trigger} variant="ghost" size="icon-sm" aria-label={`其他：${name}`} data-row-menu="">
          <EllipsisIcon />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="w-auto"
        // 選單收完、焦點回到按鈕之後才打開對話框，關掉對話框時焦點才回得來
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          trigger.current?.focus();
          const act = picked.current;
          picked.current = null;
          if (act) startAct(ui, act);
        }}
      >
        {named.map((a) => item(a, true))}
        {more.map((a) => item(a, false))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** 列上直接看得到的一顆。整頁最要緊的那一顆是黑的，其他是淡灰底：看得出是按鈕，又不用每一列都畫框。 */
export function RowButton({ act, primary, plain = 'secondary' }: { act: Act; primary?: boolean; plain?: 'secondary' | 'outline' }) {
  const ui = useUi();
  const why = useId();
  const variant = primary ? 'default' : plain;
  if (act.off)
    return (
      <>
        <span id={why} className="max-w-xs text-right text-balance wrap-anywhere text-muted-foreground">
          {act.off}
        </span>
        <Button variant={plain} size="sm" disabled aria-label={act.name} aria-describedby={why}>
          {act.label}
        </Button>
      </>
    );
  if (act.href)
    return (
      <Button asChild variant={variant} size="sm">
        <Link href={act.href} aria-label={act.name}>
          {act.label}
          <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
    );
  return (
    <Button variant={variant} size="sm" aria-label={act.name} onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}

/* ---------- 要處理的事 ---------- */
export interface Line {
  id: string;
  title: string;
  note?: string;
  /** 有寫才畫「還沒／好了」。 */
  done?: boolean;
  main?: Act | null;
  /** 兩個答案都要看得到時（買方接不接手），第二顆。 */
  other?: Act | null;
  /** 收在「⋯」的：完整名稱的，和只寫動作的。 */
  menu?: readonly (Act | null | undefined | false)[];
  more?: readonly Act[];
}
/**
 * 一件一列，固定在分頁上面。
 * first：超過這麼多件，先列前面幾件，按了才全部列出（主頁的待辦已經照要緊的順序排）。
 * fold：整張清單超過這麼多列時，辦好的先收起來；還沒辦的一律全部列出。
 */
export function Lines({ title, count, lines, empty, first = 99, fold = 99, primary }: { title: string; count?: string; lines: readonly Line[]; empty?: string; first?: number; fold?: number; primary?: boolean }) {
  const [all, setAll] = useState(false);
  const done = lines.filter((x) => x.done).length;
  const folded = lines.length > fold && done > 0 && !all;
  const cut = lines.length > first && !all;
  const shown = folded ? lines.filter((x) => !x.done) : cut ? lines.slice(0, first) : lines;
  const id = useId();
  return (
    <section aria-labelledby={id} data-part={title} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 id={id} className="text-base font-medium">
          {title}
        </h2>
        {count && <span className="text-sm text-muted-foreground tabular-nums">{count}</span>}
      </div>
      {lines.length ? (
        <ItemGroup className="gap-0! overflow-hidden rounded-2xl border">
          {shown.map((x, i) => (
            <Item key={x.id} role="listitem" size="xs" data-done={x.done === undefined ? undefined : x.done} className="min-h-11 flex-nowrap max-md:flex-wrap">
              {x.done !== undefined && (
                <ItemMedia className="size-4 text-muted-foreground [&_svg]:size-4">
                  {/* 還沒辦的只畫一個點：畫成圓圈會像可以勾的框 */}
                  {x.done ? <CircleCheckIcon aria-hidden /> : <span aria-hidden className="size-1.5 rounded-full bg-foreground" />}
                  <span className="sr-only">{x.done ? '好了' : '還沒'}</span>
                </ItemMedia>
              )}
              <ItemContent className="min-w-0 flex-row flex-wrap items-baseline gap-x-3! gap-y-0!">
                <span className={x.done ? 'text-muted-foreground tabular-nums' : 'font-medium tabular-nums'}>{x.title}</span>
                {x.note && <span className="wrap-anywhere text-muted-foreground tabular-nums">{x.note}</span>}
              </ItemContent>
              <ItemActions className="shrink-0 gap-1">
                {x.other && <RowButton act={x.other} />}
                {/* 兩個答案的那一列不放黑色按鈕：系統不替人選 */}
                {x.main && <RowButton act={x.main} primary={primary && i === 0 && !x.done && !x.other} />}
                <RowMenu name={x.title} acts={x.menu} more={x.more} />
              </ItemActions>
            </Item>
          ))}
        </ItemGroup>
      ) : (
        empty && <p className="rounded-2xl border px-3 py-2.5 text-sm text-muted-foreground">{empty}</p>
      )}
      {(cut || folded) && (
        <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
          {folded ? `看辦好的 ${done} 件` : `看全部 ${lines.length} 件`}
        </Button>
      )}
    </section>
  );
}

/* ---------- 要留意 ---------- */
export interface Heed {
  id: string;
  text: string;
  act?: Act;
}
/** 不用按、但不知道會吃虧的事：抵押、查封、謄本過期、押金。固定在最上面，用官方 Alert 的警示色調，一件一行。 */
export function Heeds({ items }: { items: readonly Heed[] }) {
  const id = useId();
  if (!items.length) return null;
  return (
    <Alert role="note" data-tone="warning" data-part="要留意" aria-labelledby={id} className="px-3 py-2.5">
      <TriangleAlertIcon aria-hidden />
      <AlertTitle id={id} role="heading" aria-level={2}>
        要留意
      </AlertTitle>
      <AlertDescription className="text-pretty [&_a]:no-underline">
        <ul className="flex flex-col gap-1">
          {items.map((x) => (
            <li key={x.id} className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <span className="min-w-0 flex-1 basis-80 wrap-anywhere tabular-nums">{x.text}</span>
              {x.act && <RowButton act={x.act} plain="outline" />}
            </li>
          ))}
        </ul>
      </AlertDescription>
    </Alert>
  );
}

/* ---------- 分頁裡的東西 ---------- */
/** 分頁開頭：小標題、一行說明、右邊的小按鈕。三樣都沒有就不畫。 */
export function TabHead({ title, note, children }: { title?: string; note?: string; children?: ReactNode }) {
  if (!title && !note && !children) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col">
        {title && <h2 className="text-sm font-medium">{title}</h2>}
        {note && <p className="wrap-anywhere text-muted-foreground tabular-nums">{note}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-2">{children}</div>}
    </div>
  );
}
/** 分頁右上的小按鈕。 */
export function SmallAct({ act }: { act: Act }) {
  const ui = useUi();
  if (act.href)
    return (
      <Button asChild variant="outline" size="sm">
        <Link href={act.href} aria-label={act.name}>
          {act.label}
          <ArrowRightIcon data-icon="inline-end" />
        </Link>
      </Button>
    );
  return (
    <Button variant="outline" size="sm" aria-label={act.name} disabled={!!act.off} onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}
/** 有細框的表格。欄位的對齊與手機的排法沿用原本的 Grid。 */
export function Sheet({ name, ...props }: React.ComponentProps<typeof Grid> & { name?: string }) {
  return (
    <div data-slot="sheet" data-name={name} className="flex flex-col gap-2 overflow-hidden rounded-2xl border [&_thead]:bg-muted/50 [&_th]:font-normal [&_th]:text-muted-foreground [&_th:first-child]:pl-3 [&_td]:md:h-11 [&_td:first-child]:pl-3 [&_td:last-child]:pr-2">
      <Grid {...props} />
    </div>
  );
}

/* ---------- 右邊的經過 ---------- */
export interface Moment {
  id: string;
  date: string;
  title: string;
  note?: string;
  tag?: string;
  href?: string;
}
/** 把一句紀錄拆成標題和說明：第一個逗號或句號以前是標題。 */
export function moment(id: string, date: string, text: string, more: Partial<Moment> = {}): Moment {
  const fix = text.startsWith('更正：');
  const body = fix ? text.slice(3) : text;
  const at = body.search(/[，。]/);
  return { id, date, title: at > 0 ? body.slice(0, at) : body, note: at > 0 ? body.slice(at + 1).replace(/。$/, '') : undefined, tag: fix ? '更正' : undefined, ...more };
}
function Dots({ items }: { items: readonly Moment[] }) {
  return (
    <ol className="flex flex-col">
      {items.map((x, i) => (
        <li key={x.id} className="flex gap-3">
          <div aria-hidden className="flex flex-col items-center pt-1.5">
            <span className="size-2 shrink-0 rounded-full border border-muted-foreground bg-background" />
            {i < items.length - 1 && <span className="w-px flex-1 bg-border" />}
          </div>
          <div className={`flex min-w-0 flex-1 flex-col gap-0.5 ${i < items.length - 1 ? 'pb-4' : ''}`}>
            {x.href ? (
              <Link href={x.href} className="w-fit wrap-anywhere tabular-nums underline-offset-4 hover:underline">
                {x.title}
              </Link>
            ) : (
              <span className="wrap-anywhere tabular-nums">{x.title}</span>
            )}
            {x.note && <p className="wrap-anywhere text-muted-foreground tabular-nums">{x.note}</p>}
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <time className="text-xs text-muted-foreground tabular-nums">{x.date}</time>
              {x.tag && <Badge variant="secondary">{x.tag}</Badge>}
            </div>
          </div>
        </li>
      ))}
    </ol>
  );
}
/** 一張卡：接下來的（有才畫）和經過的。經過的先列 first 筆。 */
export function Timeline({ title = '經過', soon, past, empty, first = 6 }: { title?: string; soon?: readonly Moment[]; past: readonly Moment[]; empty: string; first?: number }) {
  const [all, setAll] = useState(false);
  const cut = past.length > first && !all;
  return (
    <Card size="sm" data-slot="timeline" className="gap-3 shadow-none ring-border">
      {/* 沒有快到期的事就不佔位置（改版面以前也是有才出現） */}
      {soon && soon.length > 0 && (
        <>
          <CardHeader>
            <CardTitle className="text-sm">接下來 90 天</CardTitle>
          </CardHeader>
          <CardContent>
            <Dots items={soon} />
          </CardContent>
          <Separator />
        </>
      )}
      <CardHeader>
        <CardTitle className="text-sm">{title}</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col">
        {past.length ? <Dots items={cut ? past.slice(0, first) : past} /> : <p className="text-muted-foreground">{empty}</p>}
        {cut && (
          <Button variant="ghost" size="sm" className="self-start" onClick={() => setAll(true)}>
            看全部 {past.length} 筆
          </Button>
        )}
      </CardContent>
    </Card>
  );
}

/* ---------- 外框 ---------- */
export interface CalmTab {
  key: string;
  label: string;
  count?: number;
  content: ReactNode;
}
interface CalmProps {
  icon: ReactNode;
  title: string;
  /** 標題旁的編號。 */
  code?: string;
  tags?: readonly Status[];
  context?: string;
  /** 這一頁唯一的關鍵數字。 */
  figure?: { label: string; value: string; note?: string };
  more?: readonly Act[];
  second?: readonly Act[];
  main?: Act | null;
  parent?: { label: string; href: string };
  /** 分頁上面，不會被分頁收起來的：要處理的事、要留意。 */
  top?: ReactNode;
  tabs: readonly CalmTab[];
  aside?: ReactNode;
}
export function CalmPage({ icon, title, code, tags = [], context, figure, more = [], second = [], main, parent = LIST, top, tabs, aside }: CalmProps) {
  const [tab, setTab] = useState(tabs[0]?.key);
  const now = tabs.some((t) => t.key === tab) ? tab : tabs[0]?.key;
  return (
    <PageShell sidebar={SIDEBAR} parent={parent} title={title} template="detail">
      <div data-calm="" className="@container/main flex w-full max-w-7xl flex-1 flex-col gap-4">
        <div data-slot="page-heading" className="flex min-h-12 flex-wrap items-center gap-x-6 gap-y-3">
          <div className="flex min-w-0 flex-1 basis-80 items-center gap-3">
            <div aria-hidden className="flex size-10 shrink-0 items-center justify-center rounded-2xl border bg-muted text-muted-foreground [&_svg]:size-5">
              {icon}
            </div>
            <div className="flex min-w-0 flex-col gap-0.5">
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h1 className="min-w-0 text-lg font-semibold tracking-tight wrap-anywhere">{title}</h1>
                {code && <span className="text-sm text-muted-foreground tabular-nums">{code}</span>}
                {tags.map((t) => (
                  <StatusTag key={t.label} status={t} />
                ))}
              </div>
              {context && <p className="text-sm wrap-anywhere text-muted-foreground tabular-nums">{context}</p>}
            </div>
          </div>
          {figure && (
            <div data-slot="key-figure" className="flex flex-col items-end">
              <span className="text-sm text-muted-foreground">{figure.label}</span>
              <span className="text-2xl font-semibold tracking-tight tabular-nums">{figure.value}</span>
              {figure.note && <span className="text-xs text-muted-foreground tabular-nums">{figure.note}</span>}
            </div>
          )}
          {(more.length > 0 || second.length > 0 || main) && (
            <div data-slot="page-actions" className="flex flex-wrap items-center gap-2">
              {second.map((a) =>
                a.off ? (
                  // 不能按的原因寫在「要留意」，這裡不重複一次
                  <Button key={a.label} variant="outline" disabled title={a.off}>
                    {a.label}
                  </Button>
                ) : (
                  <ActButton key={a.label} act={a} />
                ),
              )}
              {main && <ActButton act={{ ...main, name: undefined }} primary />}
              {/* 不常用的、要更正的，收在最右邊 */}
              <RowMenu name="這一頁" more={more} />
            </div>
          )}
        </div>
        <Separator />
        <div className="empty:hidden *:last:mb-0">
          <Notice />
        </div>
        <div className="grid gap-6 xl:grid-cols-10">
          <div className="flex min-w-0 flex-col gap-5 text-sm xl:col-span-7">
            {top}
            <Tabs value={now} onValueChange={setTab} className="gap-3">
              <div className="flex flex-col">
                <TabsList variant="line" aria-label="內容" className="max-w-full flex-wrap justify-start">
                  {tabs.map((t) => (
                    <TabsTrigger key={t.key} value={t.key} className="flex-none px-2.5">
                      {t.label}
                      {t.count !== undefined && <span className="text-muted-foreground tabular-nums">{t.count}</span>}
                    </TabsTrigger>
                  ))}
                </TabsList>
                <Separator className="mt-1" />
              </div>
              {tabs.map((t) => (
                <TabsContent key={t.key} value={t.key} className="flex flex-col gap-3">
                  {t.content}
                </TabsContent>
              ))}
            </Tabs>
          </div>
          {aside && <aside className="min-w-0 text-sm xl:col-span-3">{aside}</aside>}
        </div>
      </div>
    </PageShell>
  );
}
