// 資產頁的內容：正在辦的事、現金帳、文件。三種排法共用，傳 unit 時只列那一個單位的。
import { useState } from 'react';
import { cn } from 'cn';
import Link from 'next/link';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { R, caseName, heldDeposits, label, receivedOn, type Lease, type State } from './store';
import { leaseStatus, rentPath, yuan, type View } from './ui';
import type { Status } from './unit';

/* R.useOf 這些是規則函式，不是 React Hook */
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks */
const ONE_LINE = ['單位', '日期', '到哪天', '收到日期', '押金', '金額', '收到', '付出', '期間', '幾天', '先辦哪件', '能做的事'];
const RIGHT = ['押金', '金額', '收到', '付出', '能做的事'];

export const Tags = ({ tags }: { tags: readonly Status[] }) => (
  <div className="flex flex-wrap gap-1">
    {tags.map((t) => (
      <StatusTag key={t.label} status={t} />
    ))}
  </div>
);

/** 金額靠右。能按的列（link）滑過才變色。 */
export function Grid({ head, rows }: { head: readonly string[]; rows: readonly { id: string; link?: boolean; cells: readonly React.ReactNode[] }[] }) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {head.map((h) => (
            <TableHead key={h} className={cn(RIGHT.includes(h) && 'text-right')}>
              {h === '能做的事' ? <span className="sr-only">{h}</span> : h}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id} className={r.link ? 'relative' : 'hover:bg-transparent'}>
            {r.cells.map((c, i) => (
              <TableCell key={head[i]} className={cn('tabular-nums', !ONE_LINE.includes(head[i]) && 'wrap-anywhere whitespace-normal', RIGHT.includes(head[i]) && 'text-right')}>
                {c}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

export const Strong = ({ children }: { children: React.ReactNode }) => <span className="font-medium">{children}</span>;
const None = ({ children }: { children: string }) => (
  <p className="text-sm text-muted-foreground">{children}</p>
);
export const Part = ({ title, note, children }: { title: string; note?: string; children: React.ReactNode }) => (
  <section className="flex flex-col gap-3">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h2 className="text-base font-medium">{title}</h2>
      {note && <span className="text-sm text-muted-foreground tabular-nums">{note}</span>}
    </div>
    {children}
  </section>
);
export const Pairs = ({ items }: { items: readonly (readonly [string, string])[] }) => (
  <dl className="grid grid-cols-2 gap-4 text-sm sm:grid-cols-4">
    {items.map(([k, v]) => (
      <div key={k} className="flex min-w-0 flex-col gap-1">
        <dt className="text-muted-foreground">{k}</dt>
        <dd className="wrap-anywhere tabular-nums">{v || '—'}</dd>
      </div>
    ))}
  </dl>
);
export const houseFacts = (s: State) =>
  [
    ['誰的', '陳先生一個人的'],
    ['誰在用', s.units.length > 1 ? R.useSummary(s).text : R.useText(s, s.units[0].id)],
    ['誰在管', R.manageSummary(s)],
    ['有什麼限制', R.limits(s)],
  ] as const;

const mine = (unit?: string) => (x: any) => !unit || x.units.includes(unit);
const current = (s: State, unit?: string) => s.cases.filter((c: Lease) => !R.isPast(s, c)).filter(mine(unit)).sort((a: Lease, b: Lease) => Number(!!a.movedIn) - Number(!!b.movedIn));

/** 真的在辦的：房客還沒入住的出租，還沒開始的委託。住進去、管起來之後就不算「正在辦」。 */
export const doing = (s: State, unit?: string) => current(s, unit).filter((c: Lease) => (c.type === 'lease' ? !c.movedIn : c.from > s.today));

/** 頁面標題已經是「正在辦的事」時，titled 傳 false，第一段不再寫一次。 */
export function Matters({ s, unit, titled = true }: { s: State; unit?: string; titled?: boolean }) {
  const now = doing(s, unit);
  const held = current(s, unit).filter((c: Lease) => !now.includes(c));
  const past = s.cases.filter((c: Lease) => R.isPast(s, c)).filter(mine(unit));
  const used = s.regs.filter((r: any) => !r.replaced && r.kind !== 'empty').filter(mine(unit));
  const span = (c: any) => (c.from ? `${c.from} 到 ${c.to}` : '');
  const list = (cases: Lease[]) => (
    <Grid
      head={['事情', '狀況', '對方', '期間']}
      rows={cases.map((c: Lease) => ({
        id: c.id,
        link: c.type === 'lease',
        cells: [
          c.type === 'lease' ? (
            <Link key="n" href={rentPath(c.id)} className="font-medium underline underline-offset-4 after:absolute after:inset-0">
              {caseName(s, c)}
            </Link>
          ) : (
            <Strong key="n">{caseName(s, c)}</Strong>
          ),
          <Tags key="t" tags={[c.type === 'lease' ? leaseStatus(s, c) : { label: '委託中', tone: 'success' }]} />,
          c.who || '還在找',
          span(c),
        ],
      }))}
    />
  );
  const going = now.length ? list(now) : <None>現在沒有正在辦的事。</None>;
  return (
    <div className="flex flex-col gap-8">
      {titled ? <Part title="正在辦的事">{going}</Part> : going}
      {held.length > 0 && <Part title="現在的租約與委託">{list(held)}</Part>}
      <Part title="以前的租約與委託">
        {past.length ? <Grid head={['事情', '狀況', '對方', '期間']} rows={past.map((c: Lease) => ({ id: c.id, cells: [<Strong key="n">{caseName(s, c)}</Strong>, <Tags key="t" tags={[{ label: c.type === 'lease' ? '已搬走' : '已到期', tone: 'neutral' }]} />, c.who, span(c)] }))} /> : <None>還沒有以前的租約或委託。</None>}
      </Part>
      {used.length > 0 && (
        <Part title="自己住與借人的紀錄">
          <Grid head={['單位', '誰在用', '期間']} rows={used.map((r: any) => ({ id: r.id, cells: [<Strong key="n">{label(s, r.units)}</Strong>, r.kind === 'self' ? '自己住' : `借給${r.who}`, r.to ? `${r.from} 到 ${r.to}` : `${r.from} 起`] }))} />
        </Part>
      )}
    </div>
  );
}

const FIRST = 10;
/** 一個單位的帳：只算記在它身上的。整棟一起付的在整棟看，不硬拆。 */
const entriesOf = (s: State, unit: string) => s.entries.filter((e: any) => e.units.includes(unit) && !(e.units.length === s.units.length && s.units.length > 1));
export function Money({ s, unit }: { s: State; unit?: string }) {
  const [all, setAll] = useState(false);
  const view = unit ? { ...s, entries: entriesOf(s, unit) } : s;
  const l = R.ledger(view);
  const rows = l.rows.filter((e: any) => e.cat !== '押金').sort((a: any, b: any) => (a.date < b.date ? 1 : -1));
  const deposits = heldDeposits(s).filter(mine(unit));
  const about = (e: any) => (e.caseId ? caseName(s, s.cases.find((c: Lease) => c.id === e.caseId)) : '');
  return (
    <div className="flex flex-col gap-8">
      <Part title="收支" note={unit && s.units.length > 1 ? '整棟一起付的，在「整棟」看' : undefined}>
        {rows.length ? (
          <>
            <Pairs items={[['收到', yuan(l.income)], ['付出', yuan(l.expense)], ['剩下', yuan(l.left)], ['記到哪天', rows[0].date]]} />
            <Grid
              head={['日期', '項目', '單位', '和哪件事有關', '收到', '付出']}
              rows={(all ? rows : rows.slice(0, FIRST)).map((e: any) => ({ id: e.id, cells: [e.date, <Strong key="n">{e.item}</Strong>, label(s, e.units), about(e), e.in ? yuan(e.in) : '', e.out ? yuan(e.out) : ''] }))}
            />
            {rows.length > FIRST && !all && (
              <Button variant="outline" className="self-start" onClick={() => setAll(true)}>
                看全部 {rows.length} 筆
              </Button>
            )}
          </>
        ) : (
          <None>還沒有收支。</None>
        )}
      </Part>
      <Part title="押金" note={deposits.length ? `共 ${yuan(deposits.reduce((t: number, d: any) => t + d.amount, 0))}，以後要還給房客，不算在收支裡` : undefined}>
        {deposits.length ? (
          <Grid
            head={['單位', '房客', '收到日期', '誰保管', '金額']}
            rows={deposits.map((d: any) => ({ id: d.id, cells: [<Strong key="u">{label(s, d.units)}</Strong>, s.cases.find((c: Lease) => c.id === d.caseId).who, receivedOn(s, d), '你', yuan(d.amount)] }))}
          />
        ) : (
          <None>現在沒有替房客保管的押金。</None>
        )}
      </Part>
    </div>
  );
}

const docsOf = (s: State, unit?: string) =>
  s.docs.map((d: any) => ({ ...d, c: d.on === 'case' ? s.cases.find((c: Lease) => c.id === d.onId) : null })).filter((d: any) => !unit || s.units.length === 1 || d.c?.units.includes(unit));

/** 這個單位在這一塊有沒有東西可看。「正在辦的事」一定有得看，沒有事也會說沒有。 */
export const hasContent = (view: View, s: State, unit: string): boolean => (view === 'money' ? entriesOf(s, unit).length > 0 || heldDeposits(s).some(mine(unit)) : view === 'docs' ? docsOf(s, unit).length > 0 : true);

export function Docs({ s, unit }: { s: State; unit?: string }) {
  const docs = docsOf(s, unit)
    .sort((a: any, b: any) => ((a.date ?? '') < (b.date ?? '') ? 1 : -1));
  if (!docs.length) return <None>還沒有這個單位的文件。</None>;
  return <Grid head={['文件', '和什麼有關', '日期']} rows={docs.map((d: any) => ({ id: d.id, cells: [<Strong key="n">{d.name}</Strong>, d.c ? caseName(s, d.c) + (d.c.who ? `，${d.c.who}` : '') : s.asset.name, d.date ?? ''] }))} />;
}
