// 兩頁樣本的共用版面（第二棒，排法甲）：一欄。頁首一列 → 待辦（第一件用全頁最大的字）→ 要知道 → 這一頁的主體 → 頁籤。
// 元件全部是官方的（official/ui），這裡只排版。和 DESIGN.md 不同的地方列在「兩頁樣本-層次與配色-說明.md」。
// 層次的規則：字級只有四種（20 待辦第一件、16 頁面標題、14 內文、12 欄名與日期）；主色只給主要按鈕與目前位置；
// 列上的動作是有底線的文字連結，最常用的一個露出，三個以上其餘才收進「⋯」。
import { useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon, CheckIcon, EllipsisIcon } from 'lucide-react';
import Link from 'next/link';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/official/ui/dropdown-menu';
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

/** 有底線的文字連結：列上的動作都用它。字色和內文相同，靠底線認得出能按，不用主色。高 24px。 */
const LINK = 'h-6 rounded-sm px-0 font-normal text-foreground underline decoration-aux underline-offset-4 hover:decoration-foreground';
export function LinkAct({ act }: { act: Act }) {
  const ui = useUi();
  const why = useId();
  if (act.off)
    return (
      <>
        <span id={why} className="max-w-xs text-right text-balance wrap-anywhere text-muted-foreground">
          {act.off}
        </span>
        <Button variant="link" size="sm" className={LINK} disabled aria-label={act.name} aria-describedby={why} data-row-act="">
          {act.label}
        </Button>
      </>
    );
  if (act.href)
    return (
      <Button asChild variant="link" size="sm" className={LINK} data-row-act="">
        <Link href={act.href} aria-label={act.name}>
          {act.label}
        </Link>
      </Button>
    );
  return (
    <Button variant="link" size="sm" className={LINK} aria-label={act.name} data-row-act="" onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}
/**
 * 一列能做的事（原則 8）：最常用的一個露出來；一共只有一兩個就都露出來；三個以上，其餘收進「⋯」。
 * 「⋯」那一格一律留著寬度，沒有選單的列，連結也和其他列對齊。
 */
export function RowActs({ name, main, rest = [], more = [], slot = true }: { name: string; main?: Act | null; rest?: readonly (Act | null | undefined | false)[]; more?: readonly Act[]; slot?: boolean }) {
  const named = rest.filter((a): a is Act => !!a);
  const all = [...(main ? [main] : []), ...named, ...more];
  if (!all.length) return null;
  const open = all.length <= 2;
  return (
    <div className="flex items-center justify-end gap-3">
      {open ? all.map((a) => <LinkAct key={a.name ?? a.label} act={a} />) : <LinkAct act={all[0]} />}
      {open ? slot && <span aria-hidden className="w-7 max-md:hidden" /> : <RowMenu name={name} acts={main ? named : named.slice(1)} more={main || named.length ? more : more.slice(1)} />}
    </div>
  );
}

/* ---------- 待辦 ---------- */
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
/** 沒有清單上的事可以按時，最上面那一塊寫的話與按鈕（例如「記下簽了買賣契約」）。 */
export interface Lead {
  title: string;
  note?: string;
  main?: Act | null;
  second?: readonly Act[];
}
const LEAD = 'flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl bg-muted p-4';
const LeadText = ({ label, title, note }: { label?: string; title: string; note?: string }) => (
  <div className="flex min-w-0 flex-1 basis-80 flex-col">
    {label && <span className="text-xs text-muted-foreground">{label}</span>}
    <span className="text-xl font-semibold wrap-anywhere tabular-nums">{title}</span>
    {note && <span className="wrap-anywhere tabular-nums">{note}</span>}
  </div>
);
/** 清單上沒有可以按的事時，待辦上面那一塊：一句話說現在該做什麼，加這一頁唯一的主要按鈕。 */
export function LeadBlock({ lead }: { lead: Lead }) {
  return (
    <div data-hero="" data-part="現在" className={LEAD}>
      <LeadText title={lead.title} note={lead.note} />
      <div data-slot="page-actions" className="flex shrink-0 flex-wrap items-center gap-2">
        {(lead.second ?? []).map((a) =>
          a.off ? (
            // 不能按的原因就是左邊那一句，不重複
            <Button key={a.label} variant="outline" disabled>
              {a.label}
            </Button>
          ) : (
            <ActButton key={a.label} act={a} />
          ),
        )}
        {lead.main && <ActButton act={{ ...lead.main, name: undefined }} primary />}
      </div>
    </div>
  );
}
/**
 * 待辦：一件一列，永遠在頁籤上面，還沒辦的一律全部列出，不收起來。
 * 還沒辦的第一件用全頁最大的字與唯一的主要按鈕（primary）；其餘是細列，動作是文字連結。
 * label：第一件上面的小字（賣掉這棟寫「下一件」）。fold：整張清單超過這麼多列時，辦好的先收成一行（只收一層）。
 */
export function Lines({ title, count, lines, empty, fold = 99, primary, label }: { title: string; count?: string; lines: readonly Line[]; empty?: string; fold?: number; primary?: boolean; label?: string }) {
  const [all, setAll] = useState(false);
  const done = lines.filter((x) => x.done).length;
  const folded = lines.length > fold && done > 0 && !all;
  const shown = folded ? lines.filter((x) => !x.done) : lines;
  const id = useId();
  // 第一件還沒辦、而且有事可以按的，放大。辦好的與只是預告的（沒有按鈕）不放大
  const hero = primary ? shown.find((x) => !x.done && (x.main || x.other)) : undefined;
  const rest = shown.filter((x) => x !== hero);
  return (
    <section aria-labelledby={id} data-part={title} className="flex flex-col gap-2">
      <div className="flex flex-wrap items-baseline gap-x-3">
        <h2 id={id} className="font-medium">
          {title}
        </h2>
        {count && <span className="tabular-nums">{count}</span>}
      </div>
      {lines.length ? (
        <div role="list" className="flex flex-col">
          {hero && (
            <div role="listitem" data-hero="" data-done={hero.done === undefined ? undefined : hero.done} className={LEAD}>
              <LeadText label={label} title={hero.title} note={hero.note} />
              <div className="flex shrink-0 flex-wrap items-center gap-3">
                {/* 兩個答案的那一列不放主要按鈕：系統不替人選 */}
                {hero.other ? (
                  <>
                    <ActButton act={hero.other} />
                    {hero.main && <ActButton act={hero.main} />}
                  </>
                ) : (
                  <>
                    <RowActs name={hero.title} rest={hero.menu} more={hero.more} slot={false} />
                    {hero.main && <ActButton act={hero.main} primary />}
                  </>
                )}
              </div>
            </div>
          )}
          {rest.map((x) => (
            <div key={x.id} role="listitem" data-done={x.done === undefined ? undefined : x.done} className="flex min-h-10 flex-wrap items-center justify-between gap-x-4 gap-y-1 border-b py-2 last:border-b-0">
              <div className="flex min-w-0 flex-1 basis-80 items-baseline gap-2">
                {x.done !== undefined && (
                  <span className="flex w-4 shrink-0 justify-center self-center text-muted-foreground [&_svg]:size-4">
                    {/* 還沒辦的只畫一個點：畫成圓圈會像可以勾的框 */}
                    {x.done ? <CheckIcon aria-hidden /> : <span aria-hidden className="size-1.5 rounded-full bg-foreground" />}
                    <span className="sr-only">{x.done ? '好了' : '還沒'}</span>
                  </span>
                )}
                <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                  <span className={x.done ? 'text-muted-foreground tabular-nums' : 'font-medium tabular-nums'}>{x.title}</span>
                  {x.note && <span className="wrap-anywhere text-muted-foreground tabular-nums">{x.note}</span>}
                </div>
              </div>
              <RowActs name={x.title} main={x.main} rest={[x.other, ...(x.menu ?? [])]} more={x.more} slot={false} />
            </div>
          ))}
        </div>
      ) : (
        empty && <p>{empty}</p>
      )}
      {folded && (
        <Button variant="link" size="sm" className={`${LINK} self-start`} onClick={() => setAll(true)}>
          看辦好的 {done} 件
        </Button>
      )}
    </section>
  );
}

/* ---------- 要知道 ---------- */
export interface Heed {
  id: string;
  text: string;
  act?: Act;
}
/** 長期的事實（抵押、押金、謄本多久以前申請的）：一般文字，一件一行，不用顏色。現在擋住你的事不放這裡，放待辦。 */
export function Knows({ items }: { items: readonly Heed[] }) {
  const id = useId();
  if (!items.length) return null;
  return (
    <section aria-labelledby={id} data-part="要知道" className="flex flex-col gap-2">
      <h2 id={id} className="font-medium">
        要知道
      </h2>
      <ul className="flex flex-col gap-2">
        {items.map((x) => (
          <li key={x.id} className="wrap-anywhere tabular-nums">
            {x.text}
            {x.act && (
              <span className="ml-2 inline-flex align-baseline">
                <LinkAct act={x.act} />
              </span>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- 走到哪一步（賣掉這棟） ---------- */
export interface Stage {
  label: string;
  note?: string;
  state: 'done' | 'now' | 'next';
}
/** 一行字：辦過的打勾，現在這一步加粗並用主色（目前位置），還沒到的用輔助色。不能按。 */
export function Stages({ items }: { items: readonly Stage[] }) {
  return (
    <ol aria-label="走到哪一步" data-part="走到哪一步" className="flex flex-wrap items-center gap-x-2 gap-y-1">
      {items.map((x, i) => (
        <li key={x.label} aria-current={x.state === 'now' ? 'step' : undefined} data-state={x.state} className="flex items-center gap-2">
          {i > 0 && <ArrowRightIcon aria-hidden className="size-3 text-aux" />}
          <span className={x.state === 'now' ? 'font-medium text-primary-text tabular-nums' : x.state === 'done' ? 'flex items-center gap-1 text-muted-foreground tabular-nums' : 'text-aux tabular-nums'}>
            {x.state === 'done' && <CheckIcon aria-hidden className="size-3.5" />}
            <span className="sr-only">{x.state === 'done' ? '辦過了：' : x.state === 'now' ? '現在：' : '還沒到：'}</span>
            {x.label}
            {x.note && <span className="font-normal"> {x.note}</span>}
          </span>
        </li>
      ))}
    </ol>
  );
}

/* ---------- 頁籤裡的東西 ---------- */
/** 頁籤開頭：小標題、一行說明、右邊的動作。三樣都沒有就不畫。 */
export function TabHead({ title, note, children }: { title?: string; note?: string; children?: ReactNode }) {
  if (!title && !note && !children) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      <div className="flex min-w-0 flex-col">
        {title && <h2 className="font-medium">{title}</h2>}
        {note && <p className="wrap-anywhere text-muted-foreground tabular-nums">{note}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-3">{children}</div>}
    </div>
  );
}
/** 頁籤右上的動作：文字連結。 */
export const SmallAct = ({ act }: { act: Act }) => <LinkAct act={act} />;
/** 表格：沒有外框，欄名用輔助色的小字，一列一條底線。欄位的對齊與手機的排法沿用原本的 Grid。 */
export function Sheet({ name, ...props }: React.ComponentProps<typeof Grid> & { name?: string }) {
  return (
    <div data-slot="sheet" data-name={name} className="flex flex-col gap-2 [&_th]:h-8 [&_th]:text-xs [&_th]:font-normal [&_th]:text-aux [&_th:first-child]:pl-0 [&_td]:md:h-10 [&_td:first-child]:md:pl-0 [&_td:last-child]:md:pr-0 [&_th:last-child]:pr-0">
      <Grid {...props} />
    </div>
  );
}

/* ---------- 經過 ---------- */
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
/** 經過：一筆一列，日期在最前面。先列 first 筆。 */
export function Timeline({ past, empty, first = 8 }: { past: readonly Moment[]; empty: string; first?: number }) {
  const [all, setAll] = useState(false);
  const cut = past.length > first && !all;
  if (!past.length) return <p className="text-muted-foreground">{empty}</p>;
  return (
    <div data-slot="timeline" className="flex flex-col gap-2">
      <ol className="flex flex-col">
        {(cut ? past.slice(0, first) : past).map((x) => (
          <li key={x.id} className="flex min-h-10 flex-wrap items-baseline gap-x-4 border-b py-2 last:border-b-0">
            <time className="w-24 shrink-0 text-xs text-aux tabular-nums">{x.date}</time>
            <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-baseline gap-x-3">
              <span className="wrap-anywhere tabular-nums">{x.title}</span>
              {x.note && <span className="wrap-anywhere text-muted-foreground tabular-nums">{x.note}</span>}
            </div>
            {x.tag &&
              (x.href ? (
                <Button asChild variant="link" size="sm" className={LINK}>
                  <Link href={x.href}>{x.tag}</Link>
                </Button>
              ) : (
                <span className="text-muted-foreground">{x.tag}</span>
              ))}
          </li>
        ))}
      </ol>
      {cut && (
        <Button variant="link" size="sm" className={`${LINK} self-start`} onClick={() => setAll(true)}>
          看全部 {past.length} 筆
        </Button>
      )}
    </div>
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
  title: string;
  /** 只放現在的狀況（等過戶、有查封、以前持有的）。長期的事實寫在「要知道」。 */
  tags?: readonly Status[];
  context?: string;
  more?: readonly Act[];
  second?: readonly Act[];
  parent?: { label: string; href: string };
  /** 頁籤上面，不會被頁籤收起來的：走到哪一步、待辦、要知道、這一頁的主體。 */
  top?: ReactNode;
  tabs: readonly CalmTab[];
}
export function CalmPage({ title, tags = [], context, more = [], second = [], parent = LIST, top, tabs }: CalmProps) {
  const [tab, setTab] = useState(tabs[0]?.key);
  const now = tabs.some((t) => t.key === tab) ? tab : tabs[0]?.key;
  return (
    <PageShell sidebar={SIDEBAR} parent={parent} title={title} template="detail">
      <div data-calm="" className="@container/main flex w-full max-w-4xl flex-1 flex-col gap-6 text-sm">
        <div data-slot="page-heading" className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
          <div className="flex min-w-0 flex-1 basis-80 flex-col">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <h1 className="min-w-0 text-base font-semibold wrap-anywhere">{title}</h1>
              {tags.map((t) => (
                <StatusTag key={t.label} status={t} />
              ))}
            </div>
            {context && <p className="wrap-anywhere text-muted-foreground tabular-nums">{context}</p>}
          </div>
          {(more.length > 0 || second.length > 0) && (
            <div data-slot="page-actions" className="flex flex-wrap items-center gap-2">
              {second.map((a) =>
                a.off ? (
                  // 不能按的原因寫在待辦最上面那一塊，這裡不重複一次
                  <Button key={a.label} variant="outline" disabled title={a.off}>
                    {a.label}
                  </Button>
                ) : (
                  <ActButton key={a.label} act={a} />
                ),
              )}
              {/* 不常用的、要更正的，收在最右邊 */}
              <RowMenu name="這一頁" more={more} />
            </div>
          )}
        </div>
        {/* 剛做完的那一行結果。沒有的時候這一格不佔間距 */}
        <div className="*:last:mb-0 has-[>[role=status]:empty]:-mb-6">
          <Notice />
        </div>
        {top}
        <Tabs value={now} onValueChange={setTab} className="gap-4">
          {/* 沒選到的頁籤：官方是主文字色的六成透明，在兩套配色上只有 4.49:1，改用次要文字的顏色 */}
          <div className="border-b pb-1">
            <TabsList variant="line" aria-label="其他資料" className="max-w-full flex-wrap justify-start gap-x-4">
              {tabs.map((t) => (
                <TabsTrigger key={t.key} value={t.key} className="flex-none px-0 text-muted-foreground">
                  {t.label}
                  {t.count !== undefined && <span className="text-muted-foreground tabular-nums">{t.count}</span>}
                </TabsTrigger>
              ))}
            </TabsList>
          </div>
          {tabs.map((t) => (
            <TabsContent key={t.key} value={t.key} className="flex flex-col gap-4">
              {t.content}
            </TabsContent>
          ))}
        </Tabs>
      </div>
    </PageShell>
  );
}
