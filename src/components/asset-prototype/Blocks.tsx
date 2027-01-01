'use client';

import { useId, useState, type ReactNode } from 'react';
import Link from 'next/link';
import { ChevronDownIcon, CircleCheckIcon, CircleDashedIcon, CircleDotIcon } from 'lucide-react';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Badge } from '@/components/reui/official/ui/badge';
import { Button } from '@/components/reui/official/ui/button';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/official/ui/collapsible';
import { Field, FieldLabel } from '@/components/reui/official/ui/field';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup, ItemMedia, ItemTitle } from '@/components/reui/official/ui/item';
import { Select, SelectContent, SelectGroup, SelectItem, SelectTrigger, SelectValue } from '@/components/reui/official/ui/select';
import { Separator } from '@/components/reui/official/ui/separator';
import { Table, TableBody, TableCell, TableFooter, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import type { Act, Ui } from '@/lib/design-system/prototype-asset/ui';
import { sectionsOf, split, type Block, type Cell, type Heed, type Line, type Moment, type Row, type RowDo, type Stage } from '@/lib/design-system/prototype-asset/view';
import { ActButton, MoreMenu } from './ActButton';
import Basis from './Basis';

// 資產這一組頁共用的區塊。全部用官方元件，樣子由元件的 variant 與 size 決定；這裡只排版，不寫顏色、字級與尺寸的值。

export interface Tools {
  ui: Ui;
  link: (href: string) => string;
}
type Variant = 'default' | 'outline' | 'ghost';

/** 一列能做的事：最常用的露出來，其餘在「其他」。 */
function RowActs({ ui, link, acts, name, main = 'outline', variant = 'outline' }: Tools & { acts: RowDo; name: string; /** 最常用那一顆的樣子。 */ main?: Variant; variant?: Variant }) {
  const { shown, hidden } = split(acts);
  return (
    <>
      {shown.map((act) => (
        <ActButton key={act.label} ui={ui} link={link} act={act} variant={act === acts.main ? main : variant} />
      ))}
      <MoreMenu ui={ui} acts={hidden} of={name} variant={variant} />
    </>
  );
}

function Heading({ title, note, id }: { title: string; note?: string; id?: string }) {
  return (
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h2 id={id} className="text-base font-medium">
        {title}
      </h2>
      {note && <span className="text-sm text-muted-foreground tabular-nums">{note}</span>}
    </div>
  );
}

/* ---------- 待辦 ---------- */
function TodoLine({ ui, link, line, first, label }: Tools & { line: Line; first: boolean; label?: string }) {
  return (
    <Item role="listitem" variant="outline" size="sm">
      {line.done !== undefined && <ItemMedia variant="icon">{line.done ? <CircleCheckIcon aria-label="辦好了" /> : <CircleDashedIcon aria-label="還沒辦" />}</ItemMedia>}
      {/* 放不下動作時，動作換到下一行，字不被擠成兩半 */}
      <ItemContent className="min-w-0 basis-60">
        <div className="flex flex-wrap items-center gap-2">
          <ItemTitle className="line-clamp-none">{line.title}</ItemTitle>
          {first && label && <Badge variant="secondary">{label}</Badge>}
        </div>
        {line.note && <ItemDescription className="line-clamp-none">{line.note}</ItemDescription>}
      </ItemContent>
      <ItemActions className="flex-wrap">
        {line.other && line.main ? (
          // 兩個答案都看得到，不替買方選：都用次要按鈕
          <>
            <ActButton ui={ui} link={link} act={line.main} />
            <ActButton ui={ui} link={link} act={line.other} />
          </>
        ) : (
          <RowActs ui={ui} link={link} acts={line} name={line.title} main={first ? 'default' : 'outline'} />
        )}
      </ItemActions>
    </Item>
  );
}
function Todo({ ui, link, block }: Tools & { block: Extract<Block, { kind: 'todo' }> }) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const { lines, fold, hero } = block;
  const folded = fold && lines.length > fold ? lines.filter((x) => x.done) : [];
  const shown = lines.filter((x) => !folded.includes(x));
  const row = (line: Line, i: number) => <TodoLine key={line.id} ui={ui} link={link} line={line} first={hero && i === 0 && !line.done} label={block.label} />;
  return (
    <section aria-labelledby={id} data-slot="asset-todos" className="flex flex-col gap-3">
      <Heading id={id} title={block.title} note={block.count} />
      {lines.length ? <ItemGroup>{shown.map(row)}</ItemGroup> : <Nothing text={block.empty} />}
      {folded.length > 0 && (
        <Collapsible open={open} onOpenChange={setOpen} className="flex flex-col items-start gap-3">
          <CollapsibleTrigger asChild>
            <Button variant="outline">{open ? '收起辦好的' : `看辦好的 ${folded.length} 件`}</Button>
          </CollapsibleTrigger>
          <CollapsibleContent className="w-full">
            <ItemGroup>{folded.map((line) => row(line, 1))}</ItemGroup>
          </CollapsibleContent>
        </Collapsible>
      )}
    </section>
  );
}

/* ---------- 走到哪一步、現在該做什麼 ---------- */
const STAGE_ICON = { done: CircleCheckIcon, now: CircleDotIcon, next: CircleDashedIcon } as const;
const STAGE_TEXT = { done: '已完成', now: '現在', next: '還沒到' } as const;
function Stages({ items }: { items: readonly Stage[] }) {
  return (
    <ol aria-label="走到哪一步" className="grid gap-4 sm:grid-cols-3">
      {items.map((stage) => {
        const Icon = STAGE_ICON[stage.state];
        return (
          <li key={stage.label} aria-current={stage.state === 'now' ? 'step' : undefined}>
            <Item size="sm" variant={stage.state === 'now' ? 'muted' : 'outline'}>
              <ItemMedia variant="icon">
                <Icon aria-hidden />
              </ItemMedia>
              <ItemContent>
                <ItemTitle>{stage.label}</ItemTitle>
                <ItemDescription className="tabular-nums">{stage.note ?? STAGE_TEXT[stage.state]}</ItemDescription>
              </ItemContent>
            </Item>
          </li>
        );
      })}
    </ol>
  );
}
function LeadBlock({ ui, link, block }: Tools & { block: Extract<Block, { kind: 'lead' }> }) {
  const { title, note, main, second = [] } = block.lead;
  return (
    <>
      <Separator />
      <section aria-label="下一步" data-slot="asset-lead" className="flex flex-wrap items-center justify-between gap-4 text-sm">
        <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
          <h2 className="text-base font-medium">{title}</h2>
          {note && <p className="text-muted-foreground">{note}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          {second.map((act) => (
            <ActButton key={act.label} ui={ui} link={link} act={act} />
          ))}
          {main && <ActButton ui={ui} link={link} act={main} variant="default" />}
        </div>
      </section>
      <Separator />
    </>
  );
}

/* ---------- 要知道 ---------- */
function HeedLine({ ui, link, heed }: Tools & { heed: Heed }) {
  return (
    // 清單列在外層：順序反過來，data-slot 會變成 collapsible，清單外觀的量測認不到這一列
    <Item asChild role="listitem" size="sm" variant="outline">
      <Collapsible>
        <ItemContent className="min-w-0 basis-60">
          <ItemTitle className="line-clamp-none">{heed.lead}</ItemTitle>
          <ItemDescription className="line-clamp-none">{heed.text}</ItemDescription>
          {heed.more && (
            <CollapsibleContent>
              <ul className="flex flex-col gap-1 pt-2">
                {heed.more.map((line) => (
                  <li key={line}>{line}</li>
                ))}
              </ul>
            </CollapsibleContent>
          )}
        </ItemContent>
        <ItemActions>
          {heed.more && (
            <CollapsibleTrigger asChild>
              <Button variant="ghost" aria-label={`細節：${heed.lead}`}>
                細節
                <ChevronDownIcon data-icon="inline-end" aria-hidden />
              </Button>
            </CollapsibleTrigger>
          )}
          {heed.act && <ActButton ui={ui} link={link} act={heed.act} variant="ghost" />}
        </ItemActions>
      </Collapsible>
    </Item>
  );
}

/* ---------- 表格 ---------- */
const textOf = (cell: Cell): string => (typeof cell === 'string' ? cell : 'strong' in cell ? cell.strong : 'href' in cell ? cell.text : `${cell.status?.label ?? ''}${cell.text}`);
function CellBody({ cell, link }: { cell: Cell; link: Tools['link'] }): ReactNode {
  if (typeof cell === 'string') return cell || '—';
  if ('strong' in cell) return <span className="font-medium">{cell.strong}</span>;
  if ('href' in cell)
    return (
      <Link href={link(cell.href)} className="font-medium underline underline-offset-4">
        {cell.text}
      </Link>
    );
  return (
    <span className="flex flex-wrap items-center gap-2">
      {cell.status && <StatusTag status={cell.status} />}
      {cell.text && <span>{cell.text}</span>}
    </span>
  );
}
/** 短的字（日期、類別、單位）不折行，長的才折，旁邊很長的說明不會把日期擠成兩行。 */
const SHORT = 14;
const cellClass = (cell: Cell, right?: boolean) => (right ? 'text-right tabular-nums' : textOf(cell).length > SHORT ? 'whitespace-normal' : undefined);
function Grid({ ui, link, block }: Tools & { block: Extract<Block, { kind: 'table' }> }) {
  const { columns, rows, footer, first, per = '筆' } = block;
  const [all, setAll] = useState(false);
  const long = first !== undefined && rows.length > first;
  // 這張表的每一列都沒有事可做時，不留一個空的欄位，金額才會靠到最右邊
  const hasActs = (row: Row) => !!row.acts && Object.values(split(row.acts)).some((list) => list.length > 0);
  const acts = rows.some(hasActs);
  const body = (row: Row) => (
    <TableRow key={row.id}>
      {row.cells.map((cell, i) => (
        <TableCell key={columns[i].label} className={cellClass(cell, columns[i].right)}>
          {textOf(cell) ? <CellBody cell={cell} link={link} /> : '—'}
        </TableCell>
      ))}
      {acts && <TableCell>{row.acts && <div className="flex justify-end gap-2">{<RowActs ui={ui} link={link} acts={row.acts} name={row.name} main="ghost" variant="ghost" />}</div>}</TableCell>}
    </TableRow>
  );
  const table = (
    <Table data-name={block.name}>
      <TableHeader>
        <TableRow>
          {columns.map((column) => (
            <TableHead key={column.label} className={column.right ? 'text-right' : undefined}>
              {column.label}
            </TableHead>
          ))}
          {acts && (
            <TableHead>
              <span className="sr-only">能做的事</span>
            </TableHead>
          )}
        </TableRow>
      </TableHeader>
      <TableBody>{(long && !all ? rows.slice(0, first) : rows).map(body)}</TableBody>
      {footer && (
        <TableFooter>
          <TableRow>
            {footer.map((text, i) => (
              <TableCell key={columns[i].label} className={cellClass(text, columns[i].right)}>
                {text}
              </TableCell>
            ))}
          </TableRow>
        </TableFooter>
      )}
    </Table>
  );
  if (!long) return table;
  return (
    <div className="flex flex-col items-start gap-3">
      {table}
      {/* 按鈕按了之後還在，鍵盤的焦點才不會掉 */}
      <Button variant="outline" aria-expanded={all} onClick={() => setAll(!all)}>
        {all ? `只看前 ${first} ${per}` : `看全部 ${rows.length} ${per}`}
      </Button>
    </div>
  );
}

/* ---------- 經過 ---------- */
const PAST_FIRST = 8;
function Past({ items, link }: { items: readonly Moment[]; link: Tools['link'] }) {
  const [all, setAll] = useState(false);
  const linked = items.some((x) => x.href);
  return (
    <div className="flex flex-col items-start gap-3">
      <Table data-name="past">
        <TableHeader>
          <TableRow>
            <TableHead>日期</TableHead>
            <TableHead>發生什麼</TableHead>
            {linked && <TableHead>哪一件</TableHead>}
          </TableRow>
        </TableHeader>
        <TableBody>
          {(all ? items : items.slice(0, PAST_FIRST)).map((x) => (
            <TableRow key={x.id}>
              <TableCell className="tabular-nums">{x.date}</TableCell>
              <TableCell className="whitespace-normal">
                <span className="font-medium">{x.title}</span>
                {!linked && x.tag && <span className="text-muted-foreground">{`（${x.tag}）`}</span>}
                {x.note && <p className="text-muted-foreground">{x.note}</p>}
              </TableCell>
              {linked && (
                <TableCell className="whitespace-normal">
                  {x.href && x.tag ? (
                    <Link href={link(x.href)} className="underline underline-offset-4">
                      {x.tag}
                    </Link>
                  ) : (
                    '—'
                  )}
                </TableCell>
              )}
            </TableRow>
          ))}
        </TableBody>
      </Table>
      {/* 按鈕按了之後還在，鍵盤的焦點才不會掉 */}
      {items.length > PAST_FIRST && (
        <Button variant="outline" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? `只看最近 ${PAST_FIRST} 筆` : `看全部 ${items.length} 筆`}
        </Button>
      )}
    </div>
  );
}

const Nothing = ({ text }: { text: string }) => (
  <Empty>
    <EmptyHeader>
      <EmptyDescription>{text}</EmptyDescription>
    </EmptyHeader>
  </Empty>
);

/** 選一個範圍，整頁的數字跟著變。選的寫在網址上，看的是哪個頁籤也留著。 */
function Pick({ ui, block }: { ui: Ui; block: Extract<Block, { kind: 'pick' }> }) {
  const id = useId();
  const go = (value: string) => {
    const href = block.href(value);
    const tab = new URLSearchParams(window.location.search).get('tab');
    ui.move(tab ? `${href}${href.includes('?') ? '&' : '?'}tab=${tab}` : href);
  };
  return (
    <Field orientation="horizontal" className="w-fit">
      <FieldLabel htmlFor={id}>{block.label}</FieldLabel>
      <Select value={block.value} onValueChange={go}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent position="popper">
          <SelectGroup>
            {block.options.map((o) => (
              <SelectItem key={o.value} value={o.value}>
                {o.label}
              </SelectItem>
            ))}
          </SelectGroup>
        </SelectContent>
      </Select>
    </Field>
  );
}

/** 分區開頭：標題、一句說明、右邊的次要動作。 */
function Head({ ui, link, block }: Tools & { block: Extract<Block, { kind: 'head' }> }) {
  const { title, note, acts = [], menu = [] } = block;
  if (!title && !note && !acts.length && !menu.length) return null;
  return (
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
        {title && <h2 className="text-base font-medium">{title}</h2>}
        {note && <p className="text-muted-foreground tabular-nums">{note}</p>}
      </div>
      <div className="flex flex-wrap gap-2">
        {acts.map((act) => (
          <ActButton key={act.label} ui={ui} link={link} act={act} />
        ))}
        <MoreMenu ui={ui} acts={menu} of={title ?? ''} />
      </div>
    </div>
  );
}

function BlockView({ ui, link, block }: Tools & { block: Block }) {
  switch (block.kind) {
    case 'todo':
      return <Todo ui={ui} link={link} block={block} />;
    case 'lead':
      return <LeadBlock ui={ui} link={link} block={block} />;
    case 'stages':
      return <Stages items={block.items} />;
    case 'heeds':
      return (
        <section aria-label={block.title} data-slot="asset-heeds" className="flex flex-col gap-3">
          <Heading title={block.title} />
          <ItemGroup>
            {block.items.map((heed) => (
              <HeedLine key={heed.id} ui={ui} link={link} heed={heed} />
            ))}
          </ItemGroup>
        </section>
      );
    case 'table':
      return block.title ? (
        <section aria-label={block.title} className="flex flex-col gap-3">
          <Heading title={block.title} note={block.note} />
          <Grid ui={ui} link={link} block={block} />
        </section>
      ) : (
        <Grid ui={ui} link={link} block={block} />
      );
    case 'pick':
      return <Pick ui={ui} block={block} />;
    case 'head':
      return <Head ui={ui} link={link} block={block} />;
    case 'facts':
      return (
        <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
          {block.items.map(([label, value]) => (
            <div key={label} className="flex min-w-0 flex-col gap-1">
              <dt className="text-muted-foreground">{label}</dt>
              <dd className="break-words tabular-nums">{value || '—'}</dd>
            </div>
          ))}
        </dl>
      );
    case 'text':
      return (
        <div className="flex flex-col gap-1 text-sm">
          {block.lines.map((line) => (
            <p key={line}>{line}</p>
          ))}
        </div>
      );
    case 'empty':
      return <Nothing text={block.text} />;
    case 'past':
      return <Past items={block.items} link={link} />;
    case 'law':
      return <Basis of={block.of} />;
  }
}

/** 頁籤以外的主體：一塊接一塊。 */
export function MainBlocks({ ui, link, blocks }: Tools & { blocks: readonly Block[] }) {
  return (
    <div data-slot="asset-main" className="flex flex-col gap-8">
      {blocks.map((block, i) => (
        <BlockView key={`${block.kind}-${i}`} ui={ui} link={link} block={block} />
      ))}
    </div>
  );
}
/** 一個頁籤的內容：分區之間的距離大於分區裡面。 */
export function TabBlocks({ ui, link, blocks }: Tools & { blocks: readonly Block[] }) {
  return (
    <div className="flex flex-col gap-8">
      {sectionsOf(blocks).map((group, i) => (
        <div key={`section-${i}`} className="flex flex-col gap-3">
          {group.map((block, k) => (
            <BlockView key={`${block.kind}-${k}`} ui={ui} link={link} block={block} />
          ))}
        </div>
      ))}
    </div>
  );
}

/** 頁首右端的動作：次要的在前，這一頁的主要動作在最右邊。 */
export function HeadActs({ ui, link, acts, menu, primary }: Tools & { primary?: Act; acts: readonly Act[]; menu: readonly Act[] }) {
  return (
    <div className="flex flex-wrap gap-2">
      {acts.map((act) => (
        <ActButton key={act.label} ui={ui} link={link} act={act} />
      ))}
      <MoreMenu ui={ui} acts={menu} of="這一頁" />
      {primary && <ActButton ui={ui} link={link} act={primary} variant="default" />}
    </div>
  );
}
