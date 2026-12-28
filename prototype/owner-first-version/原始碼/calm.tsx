// 兩頁樣本的共用版面（第三棒）：一欄，置中。頁首一列 → 剛記完的那一行 → 待辦（第一件用全頁最大的字）→ 這一頁的主體 → 長期的事 → 頁籤。
// 元件全部是官方的（official/ui），這裡只排版。和 DESIGN.md 不同的地方列在「兩頁樣本-收尾-說明.md」。
// 分區的小標與粗體短語用 600，不用 500：微軟正黑體只有細、一般、粗三種，500 會畫成一般，等於沒有加粗。
// 層次的規則：字級只有四種，值在 style.css（待辦第一件 24、頁面與分區標題 20、內文 16、次要 14）；主色只給主要按鈕與目前位置；
// 列上的動作是沒有框、沒有底線的文字按鈕，同一欄左邊對齊；指到哪一顆，只有那一顆變深。最常用的一個露出，三個以上其餘才收進「其他」。
import { createContext, use, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { ArrowRightIcon, CheckIcon, ChevronDownIcon, Undo2Icon } from 'lucide-react';
import Link from 'next/link';
import { PageShell } from '@/components/reui/blocks/sidebar-07/page-shell';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/official/ui/collapsible';
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/reui/official/ui/dropdown-menu';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/official/ui/tabs';
import { Grid } from './content';
import { HEAVY, restoreOf, reverseOf } from './undo';
import { LIST, SIDEBAR, startAct, useUi, type Act, type Status } from './ui';

/** 亮一下：連續兩次變在同一個地方時，換另一個名字，動畫才會再跑一次。 */
export const flashOf = (n: number | undefined, on: boolean) => (on && n ? (n % 2 ? 'a' : 'b') : undefined);

/* ---------- 頁首與待辦第一件的按鈕 ---------- */
/** 有框或有底色的按鈕。去別頁的不加箭頭：按鈕上寫的就是去哪裡、做什麼。 */
function BigButton({ act, primary }: { act: Act; primary?: boolean }) {
  const ui = useUi();
  const why = useId();
  const variant = primary ? 'default' : 'outline';
  if (act.off)
    return (
      <div className="flex min-w-0 flex-wrap items-center gap-2">
        <span id={why} className="max-w-sm text-balance wrap-anywhere text-muted-foreground">
          {act.off}
        </span>
        <Button variant="outline" disabled aria-label={act.name} aria-describedby={why}>
          {act.label}
        </Button>
      </div>
    );
  if (act.href)
    return (
      <Button asChild variant={variant} className={primary ? 'font-semibold' : undefined}>
        <Link href={act.href} aria-label={act.name}>
          {act.label}
        </Link>
      </Button>
    );
  return (
    <Button variant={variant} className={primary ? 'font-semibold' : undefined} aria-label={act.name} onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}

/* ---------- 一列的動作 ---------- */
/** 一列收起來的動作。acts 用完整的名稱（給報讀器），more 只寫動作。 */
export function RowMenu({ name, acts = [], more = [], alone }: { name: string; acts?: readonly (Act | null | undefined | false)[]; more?: readonly Act[]; alone?: boolean }) {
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
        {/* 寫出「其他」兩個字，不只放三個點：年紀大的屋主不一定認得。alone：規則要求整列都收起來的那幾種 */}
        <Button ref={trigger} variant="ghost" size="sm" className={`${ROW} w-19`} aria-label={`其他：${name}`} data-row-menu="" data-alone={alone || undefined}>
          其他
          <ChevronDownIcon data-icon="inline-end" aria-hidden />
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

/** 列上的動作：官方的 ghost 按鈕。沒有底線、沒有箭頭，字重一級；靜止時一層很淡的底，指到哪一顆只有那一顆變深（style.css）。去看的寫「看…」「去…」，會記下東西的寫「記下…」。 */
const ROW = 'px-2';
export function LinkAct({ act, className = '' }: { act: Act; className?: string }) {
  const ui = useUi();
  const why = useId();
  if (act.off)
    return (
      <>
        <span id={why} className="max-w-xs text-right text-balance wrap-anywhere text-muted-foreground">
          {act.off}
        </span>
        <Button variant="ghost" size="sm" className={`${ROW} ${className}`} disabled aria-label={act.name} aria-describedby={why} data-row-act="">
          {act.label}
        </Button>
      </>
    );
  if (act.href)
    return (
      <Button asChild variant="ghost" size="sm" className={`${ROW} ${className}`} data-row-act="">
        <Link href={act.href} aria-label={act.name}>
          {act.label}
        </Link>
      </Button>
    );
  return (
    <Button variant="ghost" size="sm" className={`${ROW} ${className}`} aria-label={act.name} data-row-act="" onClick={() => startAct(ui, act)}>
      {act.label}
    </Button>
  );
}
/* 同一張清單或表格裡，第一個動作、第二個動作、「其他」各佔一格，格子的寬度照這一張裡最長的那個字算：每一列的動作從同一條線開始。 */
interface Slots {
  main: string;
  side: string;
  menu: boolean;
  /** 「其他」放在第一個動作的左邊（和待辦第一件一樣），主要的那一顆固定在最右邊，不會因為某一列多了「其他」就整欄移位。 */
  menuFirst?: boolean;
}
const SlotContext = createContext<Slots | null>(null);
export interface RowDo {
  main?: Act | null;
  rest?: readonly (Act | null | undefined | false)[];
  more?: readonly Act[];
  /** 規則說要收起來的（more）一律留在選單裡，不因為動作少就露出來。例：等過戶時不叫人把房子租出去，「出租 1 樓」收在「其他」。 */
  tuck?: boolean;
}
/** 這一列露出哪幾個、收起哪幾個（原則 8）：一共只有一兩個就都露出來；三個以上只露最常用的一個。 */
function split({ main, rest = [], more = [], tuck }: RowDo) {
  const named = rest.filter((a): a is Act => !!a);
  const front = [...(main ? [main] : []), ...named];
  const all = tuck ? front : [...front, ...more];
  const shown = all.length <= 2 ? all : all.slice(0, 1);
  // 沒露出來的：先是有完整名稱的，再是只寫動作的
  return { shown, menuNamed: front.filter((a) => !shown.includes(a)), menuMore: more.filter((a) => !shown.includes(a)) };
}
/** 一個字佔一格，英文、數字與空格佔半格多一點。 */
const wide = (text: string) => [...text].reduce((n, c) => n + (/[\u0000-\u00ff]/.test(c) ? 0.6 : 1), 0);
const boxOf = (labels: string[]) => {
  const n = Math.max(0, ...labels.map(wide));
  return !n ? '' : n <= 4 ? 'md:w-22' : n <= 5 ? 'md:w-26' : n <= 6 ? 'md:w-30' : n <= 7 ? 'md:w-34' : n <= 8 ? 'md:w-38' : n <= 10 ? 'md:w-46' : 'md:w-54';
};
export function Aligned({ rows, menuFirst, children }: { rows: readonly (RowDo | null | undefined | false)[]; menuFirst?: boolean; children: ReactNode }) {
  const list = rows.filter((x): x is RowDo => !!x).map(split);
  const side = boxOf(list.map((x) => x.shown[1]?.label ?? ''));
  return <SlotContext value={{ main: boxOf(list.map((x) => x.shown[0]?.label ?? (x.menuMore.length ? '其他字' : ''))), side, menu: list.some((x) => x.shown.length > (side ? 1 : 0) && x.menuNamed.length + x.menuMore.length > 0), menuFirst }}>{children}</SlotContext>;
}
export function RowActs({ name, ...what }: { name: string } & RowDo) {
  const slots = use(SlotContext);
  const { shown, menuNamed, menuMore } = split(what);
  const menu = menuNamed.length + menuMore.length > 0;
  if (!shown.length && !menu) return null;
  const off = shown.some((a) => a.off);
  // 別列有第二個動作、這一列沒有：「其他」就放在第二格，緊接著第一個動作，不會孤零零在最右邊
  const inSide = menu && shown.length === 1 && !!slots?.side && !off;
  const box = (cls: string | undefined, child: ReactNode) => (slots && !off ? <span data-cell="" className={`flex max-md:empty:hidden md:*:w-full ${cls ?? ''}`}>{child}</span> : child);
  const tail = menu && shown.length > 0 && !inSide;
  return (
    <div data-row-acts="" className="flex items-center justify-end gap-1 max-md:ml-auto">
      {tail && slots?.menuFirst && <RowMenu name={name} acts={menuNamed} more={menuMore} />}
      {box(slots?.main, shown[0] ? <LinkAct act={shown[0]} /> : menu && <RowMenu name={name} acts={menuNamed} more={menuMore} alone />)}
      {(shown[1] || slots?.side) && box(slots?.side, shown[1] ? <LinkAct act={shown[1]} /> : inSide && <RowMenu name={name} acts={menuNamed} more={menuMore} />)}
      {slots?.menuFirst ? null : tail ? <RowMenu name={name} acts={menuNamed} more={menuMore} /> : slots?.menu && <span aria-hidden className="w-19 shrink-0 max-md:hidden" />}
    </div>
  );
}

/* ---------- 分區的標題 ---------- */
/** 20px 粗體，旁邊一句是件數或合計。內文 16px，掃過去就分得出段落。 */
function SectionTitle({ id, children, note, flash }: { id?: string; children: ReactNode; note?: string; flash?: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-3">
      <h2 id={id} className="text-base font-semibold">
        {children}
      </h2>
      {note && (
        <span data-flash={flash} className="text-muted-foreground tabular-nums">
          {note}
        </span>
      )}
    </div>
  );
}
export function Section({ title, note, part = title, children }: { title: string; note?: string; part?: string; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} data-part={part} className="flex flex-col gap-2">
      <SectionTitle id={id} note={note}>
        {title}
      </SectionTitle>
      {children}
    </section>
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
  /** 收在「其他」的：完整名稱的，和只寫動作的。 */
  menu?: readonly (Act | null | undefined | false)[];
  more?: readonly Act[];
  /** more 一律收在「其他」，不因為動作少就露出來。 */
  tuck?: boolean;
}
/** 沒有清單上的事可以按時，最上面那一塊寫的話與按鈕（例如「記下簽了買賣契約」）。 */
export interface Lead {
  title: string;
  note?: string;
  main?: Act | null;
  second?: readonly Act[];
}
const LEAD = 'flex flex-wrap items-center justify-between gap-x-8 gap-y-3 rounded-xl bg-muted px-5 py-4';
const LeadText = ({ label, title, note }: { label?: string; title: string; note?: string }) => (
  <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
    <span className="text-xl font-semibold text-balance wrap-anywhere tabular-nums">
      {label && <span className="font-normal text-muted-foreground">{label}：</span>}
      {title}
    </span>
    {note && <span className="wrap-anywhere text-muted-foreground tabular-nums">{note}</span>}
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
            <BigButton key={a.label} act={a} />
          ),
        )}
        {lead.main && <BigButton act={{ ...lead.main, name: undefined }} primary />}
      </div>
    </div>
  );
}
/**
 * 待辦：一件一列，永遠在頁籤上面，還沒辦的一律全部列出，不收起來。
 * 還沒辦的第一件用全頁最大的字與唯一的主要按鈕（primary）；其餘是細列，動作是文字按鈕。
 * label：接在第一件前面的字（賣掉這棟寫「下一件」）。plain：沒有待辦的那一句用一般大小。fold：整張清單超過這麼多列時，辦好的先收成一行（只收一層）。
 */
export function Lines({ title, count, flash, lines, empty, fold = 99, primary, label, plain, menuFirst }: { menuFirst?: boolean; title: string; count?: string; flash?: string; lines: readonly Line[]; empty?: string; fold?: number; primary?: boolean; label?: string; plain?: boolean }) {
  const [all, setAll] = useState(false);
  const done = lines.filter((x) => x.done).length;
  const folded = lines.length > fold && done > 0 && !all;
  const shown = folded ? lines.filter((x) => !x.done) : lines;
  const id = useId();
  // 第一件還沒辦、而且有事可以按的，放大。辦好的與只是預告的（沒有按鈕）不放大
  const hero = primary ? shown.find((x) => !x.done && (x.main || x.other)) : undefined;
  const rest = shown.filter((x) => x !== hero);
  const doOf = (x: Line): RowDo => ({ main: x.main, rest: [x.other, ...(x.menu ?? [])], more: x.more, tuck: x.tuck });
  return (
    <section aria-labelledby={id} data-part={title} className="flex flex-col gap-2">
      <SectionTitle id={id} note={count} flash={flash}>
        {title}
      </SectionTitle>
      {lines.length ? (
        <Aligned rows={rest.map(doOf)} menuFirst={menuFirst}>
          <div role="list" className="flex flex-col">
            {hero && (
              <div role="listitem" data-hero="" data-done={hero.done === undefined ? undefined : hero.done} className={LEAD}>
                <LeadText label={label} title={hero.title} note={hero.note} />
                <div className="flex shrink-0 flex-wrap items-center gap-2">
                  {/* 兩個答案的那一列不放主要按鈕：系統不替人選 */}
                  {hero.other ? (
                    <>
                      <BigButton act={hero.other} />
                      {hero.main && <BigButton act={hero.main} />}
                    </>
                  ) : (
                    <>
                      <SlotContext value={null}>
                        <RowActs name={hero.title} rest={hero.menu} more={hero.more} />
                      </SlotContext>
                      {hero.main && <BigButton act={hero.main} primary />}
                    </>
                  )}
                </div>
              </div>
            )}
            {rest.map((x) => (
              <div key={x.id} role="listitem" data-row="" data-done={x.done === undefined ? undefined : x.done} className="flex min-h-12 flex-wrap items-center justify-between gap-x-4 border-b py-1.5 last:border-transparent">
                <div className="flex min-w-0 flex-1 basis-80 items-baseline gap-2">
                  {x.done !== undefined && (
                    <span className="flex w-5 shrink-0 justify-center self-center text-muted-foreground [&_svg]:size-4">
                      {/* 還沒辦的只畫一個點：畫成圓圈會像可以勾的框 */}
                      {x.done ? <CheckIcon aria-hidden /> : <span aria-hidden className="size-1.5 rounded-full bg-foreground" />}
                      <span className="sr-only">{x.done ? '好了' : '還沒'}</span>
                    </span>
                  )}
                  <div className="flex min-w-0 flex-wrap items-baseline gap-x-3">
                    <span className={x.done ? 'text-muted-foreground tabular-nums' : 'font-semibold tabular-nums'}>{x.title}</span>
                    {x.note && <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">{x.note}</span>}
                  </div>
                </div>
                <RowActs name={x.title} {...doOf(x)} />
              </div>
            ))}
          </div>
        </Aligned>
      ) : (
        // 沒有待辦也是這一頁第一個要回答的事：同樣用最大的字，不加底色。plain：上面已經有一塊大字時，這一句用一般大小
        empty &&
        (plain ? (
          <p>{empty}</p>
        ) : (
          <p data-hero="" className="text-xl font-semibold">
            {empty}
          </p>
        ))
      )}
      {folded && (
        <Button variant="ghost" size="sm" className={`${ROW} -ml-2 self-start`} onClick={() => setAll(true)}>
          看辦好的 {done} 件
        </Button>
      )}
    </section>
  );
}

/* ---------- 長期的事 ---------- */
export interface Heed {
  id: string;
  /** 這一行在講什麼，粗體，掃過去就認得出來（有房貸抵押、保管押金多少、哪一天什麼到期）。 */
  lead: string;
  /** 一句話。沒有 more 時就是全部。 */
  text: string;
  /** 點開才看的細節：完整的說法、日期、每一筆。 */
  more?: readonly string[];
  act?: Act;
}
/**
 * 長期的事實（抵押、押金、謄本多久以前申請的、哪一天什麼到期）：放在這一頁的主體後面，一件一列、一句話，不用顏色。現在擋住你的事不放這裡，放待辦。
 * 有細節的，整列都能按，按了在下面展開；細節是原本完整的說法，沒有刪。
 */
export function Knows({ items }: { items: readonly Heed[] }) {
  if (!items.length) return null;
  const doOf = (x: Heed): RowDo => ({ main: x.act });
  return (
    <Section title="要知道">
      <Aligned rows={items.map(doOf)}>
        <ul className="flex flex-col">
          {items.map((x) => (
            <Collapsible key={x.id} asChild>
              <li data-row="" className="group/heed relative border-b last:border-transparent">
                <div className="flex min-h-11.75 flex-wrap items-center justify-between gap-x-4 py-1.5">
                  <div className="grid min-w-0 flex-1 basis-80 items-baseline gap-x-4 md:grid-cols-[12rem_1fr]">
                    <span className="font-semibold wrap-anywhere tabular-nums">{x.lead}</span>
                    <span className="wrap-anywhere text-muted-foreground tabular-nums">{x.text}</span>
                  </div>
                  <div className="flex items-center gap-1 max-md:ml-auto">
                    <span className="relative z-1">
                      <RowActs name={x.lead} {...doOf(x)} />
                    </span>
                    {x.more?.length ? (
                      <CollapsibleTrigger asChild>
                        {/* 整列都按得到：按鈕的範圍撐滿這一列，右邊的動作蓋在上面 */}
                        <Button variant="ghost" size="sm" data-more="" className={`${ROW} static w-19 after:absolute after:inset-0`} aria-label={`細節：${x.lead}`}>
                          細節
                          <ChevronDownIcon data-icon="inline-end" aria-hidden className="transition-transform group-data-[state=open]/heed:rotate-180" />
                        </Button>
                      </CollapsibleTrigger>
                    ) : (
                      items.some((y) => y.more?.length) && <span aria-hidden className="w-19 shrink-0 max-md:hidden" />
                    )}
                  </div>
                </div>
                {x.more?.length ? (
                  <CollapsibleContent className="relative z-1 bg-background pb-3 md:pl-52">
                    {x.more.map((t) => (
                      <p key={t} className="max-w-2xl wrap-anywhere tabular-nums">
                        {t}
                      </p>
                    ))}
                  </CollapsibleContent>
                ) : null}
              </li>
            </Collapsible>
          ))}
        </ul>
      </Aligned>
    </Section>
  );
}

/* ---------- 走到哪一步（賣掉這棟） ---------- */
export interface Stage {
  label: string;
  note?: string;
  state: 'done' | 'now' | 'next';
}
/** 一行字：辦過的打勾，現在這一步寫「現在：」、加粗並用主色（目前位置），還沒到的用輔助色。不能按。 */
export function Stages({ items }: { items: readonly Stage[] }) {
  return (
    <ol aria-label="走到哪一步" data-part="走到哪一步" className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {items.map((x, i) => (
        <li key={x.label} aria-current={x.state === 'now' ? 'step' : undefined} data-state={x.state} className="flex items-center gap-3">
          {i > 0 && <ArrowRightIcon aria-hidden className="size-4 text-aux" />}
          <span className={x.state === 'now' ? 'font-semibold text-primary-text tabular-nums' : x.state === 'done' ? 'flex items-center gap-1.5 text-muted-foreground tabular-nums' : 'text-aux tabular-nums'}>
            {x.state === 'done' && <CheckIcon aria-hidden className="size-4" />}
            {/* 現在那一步寫出「現在」：轉成灰階、或分不出顏色的人，也認得出是哪一步 */}
            {x.state === 'now' ? '現在：' : <span className="sr-only">{x.state === 'done' ? '辦過了：' : '還沒到：'}</span>}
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
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <div className="flex min-w-0 flex-1 basis-64 flex-col">
        {title && <h2 className="font-semibold">{title}</h2>}
        {note && <p className="wrap-anywhere text-muted-foreground tabular-nums">{note}</p>}
      </div>
      {children && <div className="flex shrink-0 flex-wrap items-center gap-1">{children}</div>}
    </div>
  );
}
/** 頁籤右上的動作：文字按鈕。 */
export const SmallAct = ({ act }: { act: Act }) => <LinkAct act={act} />;
/** 表格：沒有外框，欄名用次要的字，一列 48px、一條底線。欄位的對齊與手機的排法沿用原本的 Grid。narrow：第一欄是「1 樓」這種短字，固定寬度；放動作的最後一欄剛好夠寬。acts：每一列的動作，用來對齊。 */
export function Sheet({ name, narrow, acts = [], ...props }: React.ComponentProps<typeof Grid> & { name?: string; narrow?: boolean; acts?: readonly (RowDo | null | undefined | false)[] }) {
  return (
    <Aligned rows={acts}>
      <div data-slot="sheet" data-name={name} data-narrow={narrow || undefined} className="md:data-narrow:[&_th:first-child]:w-24 md:[&_th:last-child:has(.sr-only)]:w-px flex flex-col gap-2 [&_th]:h-9 [&_th]:text-xs [&_th]:font-normal [&_th]:text-aux [&_th:first-child]:pl-0 [&_td]:md:h-12 [&_td]:md:py-1 [&_td:first-child]:md:pl-0 [&_td:last-child]:md:pr-0 [&_th:last-child]:pr-0">
        <Grid {...props} />
      </div>
    </Aligned>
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
  const shown = cut ? past.slice(0, first) : past;
  const doOf = (x: Moment): RowDo | null => (x.tag && x.href ? { main: { label: x.tag, href: x.href } } : null);
  return (
    <div data-slot="timeline" className="flex flex-col gap-2">
      <Aligned rows={shown.map(doOf)}>
        <ol className="flex flex-col">
          {shown.map((x) => (
            <li key={x.id} data-row="" className="flex min-h-12 flex-wrap items-center gap-x-4 border-b py-1.5 last:border-transparent">
              <time className="w-40 shrink-0 text-xs whitespace-nowrap text-aux tabular-nums">{x.date}</time>
              <div className="flex min-w-0 flex-1 basis-64 flex-wrap items-baseline gap-x-3">
                <span className="wrap-anywhere tabular-nums">{x.title}</span>
                {x.note && <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">{x.note}</span>}
              </div>
              {doOf(x) ? <RowActs name={x.title} {...doOf(x)} /> : x.tag && <span className="text-muted-foreground">{x.tag}</span>}
            </li>
          ))}
        </ol>
      </Aligned>
      {cut && (
        <Button variant="ghost" size="sm" className={`${ROW} -ml-2 self-start`} onClick={() => setAll(true)}>
          看全部 {past.length} 筆
        </Button>
      )}
    </div>
  );
}

/* ---------- 剛記完的那一行 ---------- */
/**
 * 打勾、一句記了什麼、哪裡變了（從什麼變成什麼）、「記錯了，改回來」。捲到哪裡都釘在最上面，記完當場看得到。
 * 改回來用的是規則裡本來就有的更正；規則沒有的不放這顆按鈕。沒有的時候這一格不佔間距。
 */
function Result({ changed }: { changed: readonly string[] }) {
  const ui = useUi();
  const { store, s } = ui;
  const box = useRef<HTMLDivElement>(null);
  const n = store.last?.n;
  // 記完之後，原本那顆按鈕常常已經不在（那一件辦好了）：焦點接到這一行，按一次 Tab 就是「改回來」
  useEffect(() => {
    if (!n) return;
    const t = setTimeout(() => {
      if (!document.activeElement || document.activeElement === document.body) box.current?.focus({ preventScroll: true });
    }, 60);
    return () => clearTimeout(t);
  }, [n]);
  // 剛按過「改回來」就不再給一次：來回按不知道停在哪一邊
  const last = store.last?.undone ? null : store.last;
  const back = last && reverseOf(last.before, s, last.actions);
  const whole = last && !back && restoreOf(last.before, s, last.actions);
  const heavy = store.last?.actions.some((a) => HEAVY.includes((a as { type: string }).type));
  const goBack = () => {
    const said = '改回來了，剛才那一筆不算。';
    if (whole) {
      ui.set((now) => ({ ...now, state: whole, notice: said, last: { before: s, actions: [], n: (n ?? 0) + 1, undone: true } }));
      return '';
    }
    const why = ui.act(back!, said);
    if (!why) ui.set((now) => (now.last ? { ...now, last: { ...now.last, undone: true } } : now));
    return why;
  };
  const undo: Act | null = back || whole
    ? { label: '記錯了，改回來', ...(heavy ? { ask: () => ({ title: '把剛才那一筆改回來？', text: '會變回記之前的樣子。填過的日期、金額和證明要重新填。', ok: '改回來', go: goBack }) } : { run: () => void goBack() }) }
    : null;
  return (
    <div className="sticky top-0 z-10 bg-background has-[>[role=status]:empty]:-mb-6 has-[>[role=status]:empty]:static">
      <div ref={box} role="status" tabIndex={-1} data-part="剛做完" data-flash={flashOf(n, !!store.notice)} className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl outline-none not-empty:border not-empty:px-4 not-empty:py-2">
        {store.notice && (
          <>
            <div className="flex min-w-0 flex-1 basis-80 items-baseline gap-2">
              <CheckIcon aria-hidden className="size-4 shrink-0 self-center" />
              <div className="flex min-w-0 flex-col">
                <span className="font-semibold wrap-anywhere tabular-nums">{store.notice}</span>
                {changed.length > 0 && <span className="text-xs wrap-anywhere text-muted-foreground tabular-nums">{changed.join('。')}。</span>}
              </div>
            </div>
            {undo && (
              <Button variant="outline" size="sm" className="px-3" onClick={() => startAct(ui, undo)}>
                <Undo2Icon data-icon="inline-start" aria-hidden />
                {undo.label}
              </Button>
            )}
          </>
        )}
      </div>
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
/** 頁首的一個數字：收入扣掉支出、賣價。tab：按了打開哪個頁籤看怎麼算的。 */
export interface Figure {
  label: string;
  value: string;
  /** 數字旁邊補的一句（例如其中多少還在業者那裡）。 */
  note?: string;
  tab?: string;
  hint?: string;
  flash?: string;
}
interface CalmProps {
  title: string;
  /** 記之前和記之後，哪裡變了。 */
  changed?: readonly string[];
  /** 只放現在的狀況（等過戶、有查封、以前持有的）。長期的事實寫在「要知道」。 */
  tags?: readonly Status[];
  context?: string;
  figure?: Figure | null;
  more?: readonly Act[];
  second?: readonly Act[];
  parent?: { label: string; href: string };
  /** 頁籤上面，不會被頁籤收起來的：走到哪一步、待辦、這一頁的主體、要知道。 */
  top?: ReactNode;
  tabs: readonly CalmTab[];
}
export function CalmPage({ title, changed = [], tags = [], context, figure, more = [], second = [], parent = LIST, top, tabs }: CalmProps) {
  const [tab, setTab] = useState(tabs[0]?.key);
  const now = tabs.some((t) => t.key === tab) ? tab : tabs[0]?.key;
  const [mouse, setMouse] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  /** 頁籤在頁面最下面：換頁籤時捲到看得到內容，不會像沒有反應。 */
  const pick = (key: string, block: ScrollLogicalPosition = 'nearest') => {
    setTab(key);
    requestAnimationFrame(() => box.current?.scrollIntoView({ block, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' }));
  };
  const number = figure && (
    <span className="flex flex-col items-start">
      <span className="text-xs font-normal text-muted-foreground">{figure.label}</span>
      <span className="flex flex-wrap items-center gap-x-1 text-base font-semibold tabular-nums">
        <span data-value="">{figure.value}</span>
        {figure.tab && <ChevronDownIcon aria-hidden className="size-4 text-muted-foreground" />}
        {figure.note && (
          <span data-note="" className="ml-1 text-xs font-normal text-muted-foreground">
            {figure.note}
          </span>
        )}
      </span>
    </span>
  );
  return (
    <PageShell sidebar={SIDEBAR} parent={parent} title={title} template="detail">
      <div data-calm="" className="@container/main mx-auto flex w-full max-w-5xl flex-1 flex-col gap-6 text-sm">
        <div data-slot="page-heading" className="flex flex-wrap items-center justify-between gap-x-8 gap-y-3">
          <div className="flex min-w-0 flex-1 basis-80 flex-col">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <h1 className="min-w-0 text-base font-semibold wrap-anywhere">{title}</h1>
              {tags.map((t) => (
                <StatusTag key={t.label} status={t} />
              ))}
            </div>
            {context && <p className="text-xs wrap-anywhere text-muted-foreground tabular-nums">{context}</p>}
          </div>
          {number &&
            (figure.tab ? (
              <Button variant="ghost" data-slot="money-line" data-flash={figure.flash} className="h-auto! px-3 py-1 text-left max-md:-ml-3" aria-label={[`${figure.label} ${figure.value}`, figure.note, figure.hint].filter(Boolean).join('，')} onClick={() => pick(figure.tab!, 'start')}>
                {number}
              </Button>
            ) : (
              <div data-slot="money-line" className="px-3 py-1 max-md:-ml-3">
                {number}
              </div>
            ))}
          {(more.length > 0 || second.length > 0) && (
            <div data-slot="page-actions" className="flex flex-wrap items-center gap-2">
              {second.map((a) =>
                a.off ? (
                  // 不能按的原因寫在待辦最上面那一塊，這裡不重複一次
                  <Button key={a.label} variant="outline" disabled title={a.off}>
                    {a.label}
                  </Button>
                ) : (
                  <BigButton key={a.label} act={a} />
                ),
              )}
              {/* 不常用的、要更正的，收在最右邊 */}
              <RowMenu name="這一頁" more={more} />
            </div>
          )}
        </div>
        <Result changed={changed} />
        {top}
        {/* 頁籤元件在滑鼠按下時自己呼叫 focus()，瀏覽器會當成鍵盤走到，留下一個框。記住剛才用的是滑鼠還是鍵盤，滑鼠點的不畫框（style.css） */}
        <Tabs ref={box} value={now} onValueChange={(k) => pick(k)} data-mouse={mouse || undefined} onPointerDownCapture={() => setMouse(true)} onKeyDownCapture={() => setMouse(false)} onBlurCapture={(e) => !e.currentTarget.contains(e.relatedTarget) && setMouse(false)} className="scroll-my-4 gap-4">
          {/* 沒選到的頁籤：官方是主文字色的六成透明，在兩套配色上只有 4.49:1，改用次要文字的顏色 */}
          <div className="border-b pb-1">
            <TabsList variant="line" aria-label="其他資料" className="max-w-full flex-wrap justify-start gap-x-5">
              {tabs.map((t) => (
                <TabsTrigger key={t.key} value={t.key} className="flex-none px-1 text-muted-foreground">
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
