// 資產列表與資產頁。
import { cn } from 'cn';
import Link from 'next/link';
import DashboardDetailTemplate from '@/components/reui/templates/DashboardDetailTemplate';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/reui/official/ui/dialog';
import { Item, ItemContent, ItemDescription, ItemGroup, ItemTitle } from '@/components/reui/official/ui/item';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { R, UNIT, heldDeposits, leaseOf, receivedOn, startFinding, stepOf, type Lease, type State, type Store } from './store';
import { ASSET, LIST, PATH, SIDEBAR, depositText, leaseStatus, yuan } from './ui';
import { go } from './next-shim';

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 日期與金額不折行。 */
const ONE_LINE = ['到哪天', '收到日期', '押金', '金額'];

type Status = React.ComponentProps<typeof StatusTag>['status'];

const keeper = (d: any) => (d.at === 'agent' ? '代管公司' : '你');

function unitRow(s: State, u: { id: string; name: string }) {
  const use = R.useOf(s, u.id);
  const inside = s.cases.find((c: Lease) => c.id === use.caseId);
  const going = u.id === UNIT ? leaseOf(s) : undefined;
  const tags: Status[] = [];
  let who = '';
  if (use.kind === 'self') {
    who = '你';
    tags.push({ label: '自己住', tone: 'neutral' });
  } else if (use.kind === 'leased' || use.kind === 'overdue') {
    who = use.who;
    tags.push(leaseStatus(s, inside));
  } else {
    tags.push({ label: '沒有人用', tone: 'warning' });
  }
  if (going && !going.movedIn) tags.push(leaseStatus(s, going));
  // 押金看錢在不在手上，不看房客入住了沒：收到那天起就和現金帳相同
  const held = heldDeposits(s).filter((d: any) => d.units.includes(u.id));
  const lease = inside ?? going;
  const waived = lease?.signedOn && lease.deposit === 0;
  return { id: u.id, name: u.name, who, to: use.to ?? '', deposit: held.length ? held.map((d: any) => yuan(d.amount)).join('、') : waived ? '不收' : '', keeper: held.map(keeper).join('、'), tags };
}

/** 連結蓋滿整列，整列都能按。 */
const NextLink = ({ href, children }: { href: string; children: string }) => (
  <Link href={href} className="font-medium underline underline-offset-4 after:absolute after:inset-0">
    {children}
  </Link>
);
const Tags = ({ tags }: { tags: readonly Status[] }) => (
  <div className="flex flex-wrap gap-1">
    {tags.map((t) => (
      <StatusTag key={t.label} status={t} />
    ))}
  </div>
);

/** money 是金額欄的名稱，靠右對齊。能按的列（link）滑過才變色。 */
function Grid({ head, rows, money }: { head: readonly string[]; rows: readonly { id: string; link?: boolean; cells: readonly React.ReactNode[] }[]; money?: string }) {
  return (
    <Table>
      <TableHeader>
        <TableRow className="hover:bg-transparent">
          {head.map((h) => (
            <TableHead key={h} className={cn(h === money && 'text-right')}>
              {h}
            </TableHead>
          ))}
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.map((r) => (
          <TableRow key={r.id} className={r.link ? 'relative' : 'hover:bg-transparent'}>
            {r.cells.map((c, i) => (
              <TableCell key={head[i]} className={cn('tabular-nums', !ONE_LINE.includes(head[i]) && 'wrap-anywhere whitespace-normal', head[i] === money && 'text-right')}>
                {c}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

function Units({ s }: { s: State }) {
  const rows = s.units.map((u: any) => unitRow(s, u));
  return <Grid head={['單位', '狀況', '誰在用', '到哪天', '押金', '押金誰保管']} money="押金" rows={rows.map((r: any) => ({ id: r.id, cells: [<span key="n" className="font-medium">{r.name}</span>, <Tags key="t" tags={r.tags} />, r.who, r.to, r.deposit, r.keeper] }))} />;
}

function Matters({ s }: { s: State }) {
  const mine = leaseOf(s);
  const cases = s.cases.filter((c: Lease) => !R.isPast(s, c)).sort((a: Lease, b: Lease) => Number(b === mine) - Number(a === mine));
  return (
    <Grid
      head={['事情', '狀況', '對方', '期間']}
      rows={cases.map((c: Lease) => {
        const name = R.caseName(s, c);
        const p = R.progress(s, c);
        return { id: c.id, link: c === mine, cells: [c === mine ? <NextLink href={PATH.rent}>{name}</NextLink> : <span className="font-medium">{name}</span>, <Tags key="t" tags={[c.type === 'lease' ? leaseStatus(s, c) : { label: p.status, tone: p.tone }]} />, c.who || '還在找', c.from ? `${c.from} 到 ${c.to}` : ''] };
      })}
    />
  );
}

function Money({ s }: { s: State }) {
  const l = R.ledger(s);
  const deposits = heldDeposits(s);
  const others = l.rows.filter((e: any) => e.cat !== '押金').map((e: any) => e.date).sort();
  return (
    <div className="flex flex-col gap-8">
      <section className="flex flex-col gap-3">
        <div className="flex items-baseline gap-2">
          <h2 className="text-base font-medium">押金</h2>
          <span className="text-muted-foreground tabular-nums">共 {yuan(R.depositTotals(s).held)}，以後要還給房客</span>
        </div>
        <Grid
          head={['單位', '房客', '收到日期', '金額', '誰保管']}
          money="金額"
          rows={deposits
            .map((d: any) => ({ id: d.id, date: receivedOn(s, d), cells: [<span key="u" className="font-medium">{R.unitsLabel(s, d.units)}</span>, s.cases.find((c: Lease) => c.id === d.caseId).who, receivedOn(s, d), yuan(d.amount), keeper(d)] }))
            .sort((a: any, b: any) => (a.date < b.date ? 1 : -1))}
        />
      </section>
      <section className="flex flex-col gap-3">
        <h2 className="text-base font-medium">收支</h2>
        <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
          {[['收到', yuan(l.income)], ['付出', yuan(l.expense)], ['剩下', yuan(l.left)], ['記到哪天', others.at(-1)]].map(([k, v]) => (
            <div key={k} className="flex flex-col gap-1">
              <dt className="text-muted-foreground">{k}</dt>
              <dd className="tabular-nums">{v}</dd>
            </div>
          ))}
        </dl>
      </section>
    </div>
  );
}

function Docs({ s }: { s: State }) {
  const about = (d: any) => {
    if (d.on === 'case') return R.caseName(s, s.cases.find((c: Lease) => c.id === d.onId));
    if (d.on === 'reg') return '2 樓借給弟弟';
    return d.on === 'entry' ? '現金帳' : '整棟';
  };
  return <Grid head={['文件', '和什麼有關']} rows={[...s.docs].sort((a: any, b: any) => ((a.date ?? '') < (b.date ?? '') ? 1 : -1)).map((d: any) => ({ id: d.id, cells: [<span key="n" className="font-medium">{d.name}</span>, about(d)] }))} />;
}

const CHOICES = [
  { key: 'lease', title: '出租', note: '找房客、簽租約、收押金', off: false },
  { key: 'self', title: '自己住', note: '這份原型還沒做', off: true },
  { key: 'lend', title: '借給別人', note: '這份原型還沒做', off: true },
];

function Arrange({ store, onChange }: { store: Store; onChange: (next: Store) => void }) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button>安排 2 樓</Button>
      </DialogTrigger>
      <DialogContent showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>安排 2 樓</DialogTitle>
          <DialogDescription>2 樓接下來要做什麼？租金和日期之後再填。</DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            onChange(startFinding(store).store);
            go(PATH.rent);
          }}
        >
          <ItemGroup role="radiogroup" aria-label="2 樓接下來要做什麼">
            {CHOICES.map((c) => (
              <Item key={c.key} asChild size="sm" variant="outline" className={c.off ? 'cursor-not-allowed opacity-50' : 'cursor-pointer has-checked:border-primary has-checked:bg-muted/50 has-focus-visible:ring-3 has-focus-visible:ring-ring/30'}>
                <label>
                  <input
                    type="radio"
                    name="arrange"
                    value={c.key}
                    disabled={c.off}
                    defaultChecked={!c.off}
                    className="size-4 accent-primary outline-none"
                  />
                  <ItemContent>
                    <ItemTitle>{c.title}</ItemTitle>
                    <ItemDescription>{c.note}</ItemDescription>
                  </ItemContent>
                </label>
              </Item>
            ))}
          </ItemGroup>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button" variant="outline">
                取消
              </Button>
            </DialogClose>
            <Button type="submit">開始找房客</Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const LEAD: Record<string, string> = {
  finding: '正在找房客。',
  draft: '租約寫好了，還沒送出去簽名。',
  signing: '租約已經送出，等對方簽名。',
  deposit: '租約簽好了，等你收押金。',
  waiting: '租約簽好了，等開始日交屋。',
  handover: '開始日到了，可以交屋。',
};

export function AssetPage({ store, onChange }: { store: Store; onChange: (next: Store) => void }) {
  const s = store.state;
  const c = leaseOf(s);
  const step = stepOf(s);
  const lead =
    step === 'vacant'
      ? { headline: '2 樓沒有人用', detail: `從 ${R.useOf(s, UNIT).from} 起空著。想租出去，請按「安排 2 樓」。` }
      : step === 'done'
        ? { headline: `2 樓已經租給${c.who}`, detail: `租到 ${c.to}，每月租金 ${yuan(c.rent)}${c.deposit ? `，押金 ${depositText(s, c)}` : '，沒有收押金'}。` }
        : { headline: '2 樓正在辦出租', detail: LEAD[step] };
  return (
    <DashboardDetailTemplate
      title={ASSET}
      context="一張權狀，連土地。底下有 4 個單位。"
      sidebar={SIDEBAR}
      parent={LIST}
      actionNode={
        step === 'vacant' ? (
          <Arrange store={store} onChange={onChange} />
        ) : step === 'done' ? undefined : (
          <Button asChild>
            <Link href={PATH.rent}>繼續辦 2 樓出租</Link>
          </Button>
        )
      }
      lead={lead}
      facts={[
        { label: '誰的', value: '陳先生一個人的' },
        { label: '誰在用', value: R.useSummary(s).text },
        { label: '誰在管', value: R.manageSummary(s) },
        { label: '有什麼限制', value: R.limits(s) },
      ]}
      tabs={{
        label: '資產內容',
        current: 'units',
        items: [
          { key: 'units', label: '單位', content: <Units s={s} /> },
          { key: 'matters', label: '正在辦的事', content: <Matters s={s} /> },
          { key: 'money', label: '現金帳', content: <Money s={s} /> },
          { key: 'docs', label: '文件', content: <Docs s={s} /> },
        ],
      }}
    />
  );
}

export function ListPage({ store }: { store: Store }) {
  const s = store.state;
  const vacant = R.useSummary(s).vacant;
  return (
    <DashboardListTemplate
      title={LIST.label}
      sidebar={SIDEBAR}
      heading={{ title: LIST.label, description: '你的房子和土地。' }}
      tables={[
        {
          id: 'assets',
          label: LIST.label,
          columns: [
            { key: 'title', label: '名稱', kind: 'title' },
            { key: 'status', label: '狀況', kind: 'status' },
            { key: 'use', label: '誰在用', kind: 'text' },
          ],
          rows: [{ id: 'house', href: PATH.asset, values: { title: ASSET, status: vacant ? { label: `${vacant} 個單位沒有人用`, tone: 'warning' } : { label: '都有人用', tone: 'success' }, use: R.useSummary(s).text } }],
          facets: [],
          search: { label: '搜尋名稱', placeholder: '搜尋名稱', keys: ['title'] },
          emptyText: '目前沒有資產。',
          noMatchText: '沒有符合的資產。',
        },
      ]}
    />
  );
}
