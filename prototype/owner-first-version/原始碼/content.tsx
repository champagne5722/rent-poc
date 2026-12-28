// 正在辦的事、現金帳、文件，各自一頁。換資產頁的排法時，這三頁不用改。
import { useState } from 'react';
import { cn } from 'cn';
import Link from 'next/link';
import { StatusTag } from '@/components/reui/blocks/tasks/status-tag';
import { Button } from '@/components/reui/official/ui/button';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/reui/official/ui/table';
import { leaseStatus } from './lease-acts';
import { mandateStatus } from './mandate-acts';
import { FormBody, type FieldDef } from './form';
import { saleLeft } from './sale';
import { BOOK_CATS, NO_END, R, agentHolds, book, catOf, catsFor, termText, unpaidFees, waitOf, amount, canFix, byCase, caseName, caseOf, cj, holderName, label, mandateStep, stepOf, type Case, type Deposit, type Entry, type State } from './store';
import { ActButton, FormPage, Leave, More, PATH, Page, VIEWS, casePath, houseOf, rentPath, useUi, viewPath, yuan, type Act, type Status, type Ui } from './ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
const ONE_LINE = ['單位', '日期', '到哪天', '收到日期', '押金', '金額', '收到', '付出', '期間', '要付的日子', '應收', '還有幾天', '代收租金', '代管費', '交給你', '類別', '每月租金', '能做的事'];
const RIGHT = ['每月租金', '代收租金', '代管費', '交給你', '押金', '金額', '收到', '付出', '應收', '還有幾天', '能做的事'];

export const Tag = ({ status }: { status: Status }) => <StatusTag status={status} />;
/** 金額靠右。能按的列（link）滑過才變色。first：先列前幾筆，其他按了才看；keep 的一定看得到。 */
const LINK = 'inline-flex min-h-6 items-center underline underline-offset-4';
/** 手機寬度放不下整張表：一列變一張卡，每格前面寫欄位名稱，金額不會跑到畫面外。 */
const CARD_CELL = 'max-md:flex max-md:items-baseline max-md:justify-between max-md:gap-4 max-md:p-0 max-md:px-2 max-md:whitespace-normal max-md:empty:hidden max-md:has-[>div:empty]:hidden max-md:before:shrink-0 max-md:before:text-muted-foreground max-md:data-label:before:content-[attr(data-label)]';
export function Grid({ head, rows: every, first, unit = '筆' }: { head: readonly string[]; first?: number; unit?: string; rows: readonly { id: string; link?: boolean; muted?: boolean; keep?: boolean; flash?: string; cells: readonly React.ReactNode[] }[] }) {
  const [all, setAll] = useState(false);
  const cut = !!first && every.some((r, i) => i >= first && !r.keep) && !all;
  const rows = cut ? every.filter((r, i) => i < first || r.keep) : every;
  return (
    <>
    <Table>
      <TableHeader className="max-md:sr-only">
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
          <TableRow key={r.id} data-flash={r.flash} className={cn('max-md:flex max-md:flex-col max-md:gap-1 max-md:py-3', r.link ? 'relative' : 'hover:bg-transparent', r.muted && 'text-muted-foreground')}>
            {r.cells.map((c, i) => (
              <TableCell key={head[i]} data-label={i && head[i] !== '能做的事' ? head[i] : undefined} className={cn(CARD_CELL, !i && 'max-md:justify-start max-md:before:hidden', 'tabular-nums', !ONE_LINE.includes(head[i]) && 'wrap-anywhere whitespace-normal', RIGHT.includes(head[i]) && 'text-right')}>
                {head[i] === '能做的事' ? c && <div className="flex flex-wrap justify-end gap-2">{c}</div> : c}
              </TableCell>
            ))}
          </TableRow>
        ))}
      </TableBody>
    </Table>
    {cut && (
      <Button variant="outline" className="self-start" onClick={() => setAll(true)}>
        看全部 {every.length} {unit}
      </Button>
    )}
    </>
  );
}
export const Strong = ({ children }: { children: React.ReactNode }) => <span className="font-semibold">{children}</span>;
/** 整列都能按的連結。 */
export const RowLink = ({ href, children }: { href: string; children: React.ReactNode }) => (
  <Link href={href} className={cn(LINK, 'font-medium after:absolute after:inset-0')}>
    {children}
  </Link>
);
export const None = ({ children }: { children: string }) => <p className="text-muted-foreground">{children}</p>;
export const Part = ({ title, note, tag, foot, children }: { title: string; note?: string; tag?: Status; foot?: React.ReactNode; children: React.ReactNode }) => (
  <section className="flex flex-col gap-3">
    <div className="flex flex-wrap items-baseline gap-x-2">
      <h2 className="text-base font-medium">{title}</h2>
      {tag && <Tag status={tag} />}
      {note && <span className="text-muted-foreground tabular-nums">{note}</span>}
    </div>
    {children}
    {foot}
  </section>
);
export const Pairs = ({ items }: { items: readonly (readonly [string, string])[] }) => (
  <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
    {items.map(([k, v]) => (
      <div key={k} className="flex min-w-0 flex-col gap-1">
        <dt className="text-muted-foreground">{k}</dt>
        <dd className="wrap-anywhere tabular-nums">{v || '—'}</dd>
      </div>
    ))}
  </dl>
);

/* ---------- 正在辦的事 ---------- */
export const caseStatus = (s: State, c: Case): Status => (c.type === 'lease' ? leaseStatus(s, c) : c.type === 'mandate' ? mandateStatus(s, c) : s.transfer ? { label: '已過戶', tone: 'neutral' } : { label: '等過戶', tone: 'warning' });
/** 真的在辦的：還沒開始的，和還沒收尾的。住進去、管起來之後就不算「正在辦」。 */
export const isDoing = (s: State, c: Case) => s.transfer ? c.type === 'lease' && (['settle', 'refund'].includes(stepOf(s, c)) || !!waitOf(c)) : (c.type === 'lease' ? !['living', 'owing', 'closed'].includes(stepOf(s, c)) : c.type === 'mandate' ? !['running', 'done'].includes(mandateStep(s, c)) : !s.transfer);
export const isOver = (s: State, c: Case) => s.transfer ? !isDoing(s, c) : (c.type === 'lease' ? stepOf(s, c) === 'closed' : c.type === 'mandate' ? mandateStep(s, c) === 'done' : !!s.transfer);

export function MattersPage() {
  const ui = useUi();
  const { s } = ui;
  const cases = [...s.cases].reverse();
  // 過戶之後還沒交接完，賣房這件事就還在辦
  const left = s.transfer ? saleLeft(ui).all : 0;
  const now = cases.filter((c: Case) => isDoing(s, c) || (left && c.type === 'sale'));
  const past = cases.filter((c: Case) => isOver(s, c) && !now.includes(c));
  const held = cases.filter((c: Case) => !now.includes(c) && !past.includes(c));
  const used = s.regs.filter((r: any) => !r.replaced && r.kind !== 'empty');
  const list = (of: Case[]) => (
    <Grid
      head={['事情', '狀況', '對方', '期間']}
      rows={of.map((c) => ({
        id: c.id,
        link: true,
        cells: [
          <RowLink key="n" href={casePath(c)}>
            {caseName(s, c)}
          </RowLink>,
          <Tag key="t" status={left && c.type === 'sale' ? { label: `已過戶，還有 ${left} 件要交接`, tone: 'warning' } : caseStatus(s, c)} />,
          c.who || '還在找',
          !c.from ? '' : c.movedOut || c.to !== NO_END ? `${c.from} 到 ${c.lastDay || (c.movedOut && c.endedBy !== '續約' ? c.movedOut : c.to)}` : termText(c),
        ],
      }))}
    />
  );
  return (
    <Page title={VIEWS.matters} parent={houseOf(s)}>
      {now.length ? list(now) : <None>現在沒有正在辦的事。</None>}
      {held.length > 0 && <Part title="現在的租約與委託">{list(held)}</Part>}
      {past.length > 0 && <Part title="以前的租約與委託">{list(past)}</Part>}
      {used.length > 0 && (
        <Part title="自己住與借人的紀錄">
          <Grid head={['單位', '誰在用', '期間']} rows={used.map((r: any) => ({ id: r.id, cells: [<Strong key="n">{label(s, r.units)}</Strong>, r.kind === 'self' ? '自己住' : `借給${r.who}`, (r.leftOn ?? r.to) === NO_END ? `${r.from} 起，沒有定到哪天` : r.to ? `${r.from} 到 ${r.leftOn ?? r.to}` : `${r.from} 起`] }))} />
        </Part>
      )}
    </Page>
  );
}

/* ---------- 現金帳 ---------- */
const FIRST = 12;
const correctable = (s: State, e: Entry) => canFix(s, e) && !e.dep && !e.settle && e.fix !== 'reverse' && !R.voided(s, e);
/** 一筆帳能做的事。租金從租約改，業者記的由業者改。 */
export function entryActs(ui: Ui, e: Entry): Act[] {
  const { s, act } = ui;
  if (e.by === 'agent' || !correctable(s, e)) return [];
  const drop: Act = { label: '這筆不該記', ask: () => ({ title: '這一筆不算？', text: '原本那筆會留著，並多一筆把它抵掉，合計就不算它。', lines: [`${e.date}，${e.item}，${yuan(e.in || e.out)}`], ok: '這一筆不算', go: () => act([{ type: 'voidEntry', id: e.id }], `「${e.item}」取消了。`) }) };
  const file: Act = { label: '放收據', ask: () => ({ title: '放收據', text: e.item, fields: [{ id: 'file', label: '收據', kind: 'file' }], ok: '放好', go: (v) => act([{ type: 'attach', id: e.id, name: v.file }], `收據放好了，在「文件」找得到。`) }) };
  // 分給買方的錢只能整筆取消；抵來抵去的由那一步自己更正
  if (e.what === 'split' || e.toBuyer) return [drop];
  if (e.what && !['price', 'comp'].includes(e.what)) return [];
  if (e.period) {
    return [
      {
        label: '更正金額或日期',
        ask: () => ({
          title: '更正收到的租金',
          text: cj(`${label(s, e.units)} ${e.rentOf} 那一期，${e.date} 收到 ${yuan(e.in)}。原本那筆會留著。記錯期別時，改選「這筆不該記」，再重新記一次。`),
          fields: [
            { id: 'amount', label: '正確的金額（元）', kind: 'money', half: true },
            { id: 'date', label: '哪一天收到', kind: 'date', half: true },
          ],
          init: { amount: String(e.in), date: e.date },
          check: (v): Record<string, string> => ({ date: notYet(s, v.date), amount: amount(v.amount) === e.in && v.date === e.date ? '和原本一樣，不用更正。' : '' }),
          ok: '更正',
          go: (v) => act([{ type: 'fixRent', id: e.id, amount: amount(v.amount), date: v.date }], `租金更正成 ${v.date} 收到 ${yuan(amount(v.amount))}。`),
        }),
      },
      drop,
      ...(s.transfer ? [] : [file]),
    ];
  }
  if (e.what === 'comp') return [];
  return [
    {
      label: '更正項目、日期或金額',
      ask: () => ({
        title: '更正這一筆',
        text: '改成正確的內容。原本那筆會留著，並多一筆正確的。',
        fields: [
          { id: 'item', label: '項目', kind: 'text' },
          { id: 'dir', label: '收到還是付出', kind: 'select', half: true, options: DIRS },
          { id: 'amount', label: '金額（元）', kind: 'money', half: true },
          { id: 'date', label: '哪一天', kind: 'date', half: true },
          { id: 'cat', label: '類別', kind: 'select', half: true, options: CATS.map((c) => ({ value: c, label: c })), hint: catHint },
          { id: 'units', label: '記在哪裡', kind: 'select', options: places(s, e.units) },
        ],
        init: { item: e.item.replace(/（更正後）$/, ''), dir: e.in ? 'in' : 'out', date: e.date, amount: String(e.in || e.out), cat: e.cat, units: e.units.join(',') },
        check: (v) => ({ date: notYet(s, v.date), cat: wrongWay(v) }),
        ok: '更正',
        go: (v) => act([{ type: 'fixEntry', id: e.id, item: v.item, dir: v.dir, date: v.date, amount: amount(v.amount), cat: v.cat, units: v.units.split(',') }], `「${v.item}」更正好了。`),
      }),
    },
    drop,
    file,
  ];
}
const DIRS = [
  { value: 'out', label: '付出' },
  { value: 'in', label: '收到' },
];
const notYet = (s: State, d: string) => (d > s.today ? `今天是 ${s.today}，還沒到這一天。` : '');
const CATS = BOOK_CATS.map((c) => c.name);
/** 選了類別，用一句話說明差別（#1587）。不說哪一筆能扣稅。 */
const catHint = (v: Record<string, string>) => BOOK_CATS.find((c) => c.name === v.cat)?.hint;
/** 收到的選了付出的類別，或反過來。 */
const wrongWay = (v: Record<string, string>) => {
  const c = BOOK_CATS.find((x) => x.name === v.cat);
  return c && c.dir !== 'both' && c.dir !== v.dir ? `「${c.name}」是${c.dir === 'in' ? '收到' : '付出'}的錢。請改選類別，或改上面的收到與付出。` : '';
};
const places = (s: State, now?: string[]) => {
  const list = [...(s.units.length > 1 ? [{ value: s.units.map((u: any) => u.id).join(','), label: '整棟' }] : []), ...s.units.map((u: any) => ({ value: u.id, label: u.name }))];
  return now && !list.some((x) => x.value === now.join(',')) ? [...list, { value: now.join(','), label: label(s, now) }] : list;
};
export const receivedOn = (s: State, d: Deposit) => s.entries.find((e: Entry) => e.dep === d.id && !e.move)?.date ?? '';

export function MoneyPage() {
  const ui = useUi();
  const { s } = ui;
  const l = book(s);
  const rows = l.rows.map((e: Entry, i: number) => ({ e, i })).filter(({ e }: any) => e.cat !== '押金').sort((a: any, b: any) => (a.e.date === b.e.date ? b.i - a.i : a.e.date < b.e.date ? 1 : -1)).map((x: any) => x.e);
  const deposits = byCase(R.deposits(s).filter((d: Deposit) => d.held)).sort((a, b) => (a.units[0] < b.units[0] ? -1 : 1));
  const total = deposits.reduce((t: number, d: Deposit) => t + d.amount, 0);
  /** 收支算進來了、業者還沒交給你的錢。 */
  const away = s.cases.filter((c: Case) => c.type === 'mandate' && c.stage === 'signed').map((c: Case) => ({ who: c.who, net: agentHolds(s, c).net })).filter((x: { net: number }) => x.net > 0);
  const unpaid = unpaidFees(s);
  /** 賣價、買價沒記，獲利就算不出來。什麼時候都能補。 */
  const price = (what: '賣價' | '買價'): Act => ({
    label: `補記${what}`,
    ask: () => ({
      title: `補記${what}`,
      text: what === '賣價' ? '買賣契約上寫的總價。' : '當初買這間房子的總價。契稅、代書費另外記一筆。',
      fields: [
        { id: 'amount', label: `${what}（元）`, kind: 'money', half: true, placeholder: '例如：12000000' },
        { id: 'date', label: '哪一天', kind: 'date', half: true },
      ],
      init: { date: what === '賣價' ? (s.transfer?.date ?? s.today) : '' },
      check: (v) => ({ date: notYet(s, v.date) }),
      ok: '記下來',
      go: (v) => ui.act([{ type: 'addEntry', date: v.date, item: what, amount: amount(v.amount), cat: what === '賣價' ? '賣出' : '買進', dir: what === '賣價' ? 'in' : 'out', units: s.units.map((u: any) => u.id) }], `${what} ${yuan(amount(v.amount))}記好了。`),
    }),
  });
  return (
    <Page title={VIEWS.money} parent={houseOf(s)} main={{ label: '記一筆', href: PATH.entry }}>
      <Part title="收支">
        {rows.length ? (
          <>
            <Pairs items={[['持有的收入', yuan(l.income)], ['持有的支出', yuan(l.expense)], ['付給業者', yuan(l.agent)], ['持有期間的收益', yuan(l.left)]]} />
            <p className="text-muted-foreground tabular-nums">持有期間的收益是收入減掉支出和付給業者的錢，不是稅額。帳記到 {rows[0].date}。</p>
            {away.length > 0 && <p>{cj(`業者代收的租金裡，還有 ${away.map((x: { who: string; net: number }) => `${yuan(x.net)}在${x.who}那裡`).join('、')}，沒交給你。`)}</p>}
            {l.unpaid > 0 && <p>{cj(`業者記了代管費，還有 ${yuan(l.unpaid)}沒付。付了才算進「付給業者」，現在先不扣。`)}</p>}
            <Grid
              head={['日期', '項目', '類別', '單位', '收到', '付出', '能做的事']}
              first={FIRST}
              rows={rows.map((e: Entry) => {
                const off = R.voided(s, e);
                const c = e.caseId && caseOf(s, e.caseId);
                return {
                  id: e.id,
                  muted: off || unpaid.has(e.id),
                  cells: [
                    e.date,
                    <div key="n" className="flex flex-col gap-1">
                      <Strong>{e.item}</Strong>
                      {(c || off || e.by === 'agent') && (
                        <span className="text-muted-foreground">
                          {!off && e.by === 'agent' && (e.in ? (e.settledOn ? '業者代收，交給你了。' : '業者代收，還在業者那裡。') : unpaid.has(e.id) ? '業者記的，你還沒付，先不算。' : '業者記的。')}
                          {off && e.fix !== 'reverse' ? '記錯的，不算在合計。' : off ? '和記錯的那筆抵掉。' : ''}
                          {c && (
                            <Link href={casePath(c)} className={LINK}>
                              {caseName(s, c)}
                            </Link>
                          )}
                        </span>
                      )}
                    </div>,
                    catOf(e),
                    label(s, e.units),
                    e.in ? yuan(e.in) : '',
                    e.out ? yuan(e.out) : '',
                    <More key="a" acts={entryActs(ui, e)} name={`${e.date} ${e.item}`} />,
                  ],
                };
              })}
            />
            {!s.transfer && rows.some((e: Entry) => e.by === 'agent') && <p className="text-muted-foreground">業者代收和業者記的，記錯了請業者更正。</p>}
            {!s.transfer && rows.some((e: Entry) => !R.voided(s, e) && e.settle) && <p className="text-muted-foreground">從押金扣的，要到那份租約按「更正結清的金額」。</p>}
          </>
        ) : (
          <None>還沒有收支。</None>
        )}
      </Part>
      {l.sale && (
        <Part title="賣掉的獲利" note={l.sale.lack.length ? `還沒記${l.sale.lack.join('和')}，算不出來` : '和持有期間的收益分開算，不是稅額'}>
          <Pairs items={[['賣價', l.sale.price ? yuan(l.sale.price) : '還沒記'], ['買進花的', l.sale.bought ? yuan(l.sale.bought) : '還沒記'], ['改良花的', l.sale.better ? yuan(l.sale.better) : '沒有記'], ['賣出的費用', l.sale.fee ? yuan(l.sale.fee) : '沒有記'], ['土地增值稅', l.sale.tax ? yuan(l.sale.tax) : '沒有記'], ['賣掉的獲利', l.sale.lack.length ? '算不出來' : yuan(l.sale.profit)]]} />
          {l.sale.lack.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {l.sale.lack.map((x) => (
                <ActButton key={x} act={price(x as '賣價' | '買價')} />
              ))}
            </div>
          )}
        </Part>
      )}
      <Part title="押金" note={deposits.length ? `共 ${yuan(total)}，以後要還給承租人，不算在收支裡` : undefined}>
        {deposits.length ? (
          <Grid
            head={['單位', '承租人', '收到日期', '誰保管', '金額']}
            rows={deposits.map((d: Deposit) => ({
              id: d.id,
              link: true,
              cells: [
                <RowLink key="u" href={rentPath(d.caseId)}>
                  {label(s, d.units)}
                </RowLink>,
                caseOf(s, d.caseId).who,
                receivedOn(s, d),
                holderName(s, d),
                yuan(d.amount),
              ],
            }))}
          />
        ) : (
          <None>現在沒有替承租人保管的押金。</None>
        )}
      </Part>
    </Page>
  );
}

export function EntryPage() {
  const { s, store, set, act } = useUi();
  const v = { dir: 'out', date: s.today, units: s.units.map((u: any) => u.id).join(','), ...store.forms.entry };
  const fields: FieldDef[] = [
    {
      id: 'dir',
      label: '收到還是付出',
      kind: 'radio',
      options: [
        { value: 'out', label: '付出', note: '修理、稅費、保險、裝修、買房子的錢等' },
        { value: 'in', label: '收到', note: '租金請到租約記，搬走後補收的也是，會自動出現在這裡' },
      ],
    },
  ];
  return (
    <FormPage title="記一筆" text="修理、稅費和其他收支。記錯了之後可以更正。" parent={houseOf(s)}>
      <FormBody
        name="記一筆"
        value={v}
        // 收到和付出能選的類別不同：換了方向，選過的不合就清掉
        fill={(next, changed) => (changed === 'dir' && !catsFor(next.dir).some((c) => c.name === next.cat) ? { ...next, cat: '' } : next)}
        onValue={(next) => set({ ...store, forms: { ...store.forms, entry: next } })}
        groups={[
          { fields },
          {
            fields: [
              { id: 'item', label: '項目', kind: 'text', placeholder: '例如：修水塔' },
              { id: 'cat', label: '類別', kind: 'select', half: true, options: catsFor(v.dir).map((c) => ({ value: c.name, label: c.name })), hint: (x) => catHint(x) ?? (x.dir === 'in' ? '收到的保險理賠、違約金，選「持有的收入」。' : '修理、稅費、保險，選「持有的支出」。') },
              { id: 'units', label: '記在哪裡', kind: 'select', half: true, options: places(s) },
              { id: 'amount', label: '金額（元）', kind: 'money', half: true, placeholder: '例如：3000' },
              { id: 'date', label: '哪一天', kind: 'date', half: true },
              { id: 'file', label: '收據', kind: 'file', optional: true },
            ],
          },
        ]}
        check={(x) => ({ date: x.date > s.today ? `今天是 ${s.today}，還沒到這一天。` : '', cat: wrongWay(x) })}
        ok="記下來"
        cancel={<Leave href={viewPath('money')} />}
        go={(x) => {
          const why = act([{ type: 'addEntry', date: x.date, item: x.item, amount: amount(x.amount), cat: x.cat, dir: x.dir, units: x.units.split(','), file: x.file }], `記下${x.dir === 'in' ? '收到' : '付出'}「${x.item}」${yuan(amount(x.amount))}。`, viewPath('money'));
          if (!why) set((now) => ({ ...now, forms: { ...now.forms, entry: {} } }));
          return why;
        }}
      />
    </FormPage>
  );
}

/* ---------- 文件 ---------- */
export const docAbout = (s: State, d: any): { text: string; href?: string } => {
  const c = d.on === 'case' ? caseOf(s, d.onId) : d.on === 'entry' ? null : undefined;
  if (c) return { text: caseName(s, c) + (c.who && c.type !== 'sale' ? `，${c.who}` : ''), href: casePath(c) };
  if (d.on === 'entry') return { text: s.entries.find((e: Entry) => e.id === d.onId)?.item ?? '', href: viewPath('money') };
  if (d.on === 'reg') return { text: cj(`${label(s, s.regs.find((r: any) => r.id === d.onId)?.units ?? [])}借用`) };
  return { text: s.asset.name };
};
/** 看一份文件的內容。原型沒有真的檔案，只列出重點。 */
export const docAct = (ui: Ui, d: any): Act => ({
  label: '看內容',
  name: `看內容：${d.name}`,
  ask: () => ({ title: d.name, text: `${d.date}，${docAbout(ui.s, d).text}`, lines: d.info?.length ? d.info : [`檔案：${d.name}`], ok: '看完了', cancel: d.own ? '拿掉這份' : undefined, view: true, onCancel: d.own ? () => void ui.act([{ type: 'dropDoc', id: d.id }], `「${d.name}」拿掉了。`) : undefined, go: () => '' }),
});
export const putDoc = (ui: Ui, on: 'asset' | 'case', onId?: string): Act => ({
  label: '放一份文件',
  ask: () => ({
    title: '放一份文件',
    text: '會一直跟著這間房子。',
    fields: [
      { id: 'name', label: '這是什麼', kind: 'text', placeholder: '例如：火險保單' },
      { id: 'file', label: '檔案', kind: 'file' },
    ],
    ok: '放好',
    go: (v) => ui.act([{ type: 'putDoc', name: v.name, file: v.file, on, onId }], `「${v.name}」放好了。`),
  }),
});
export function DocRows({ docs, where = true }: { docs: any[]; where?: boolean }) {
  const ui = useUi();
  const { s } = ui;
  return (
    <Grid
      head={['文件', ...(where ? ['和什麼有關'] : []), '日期', '能做的事']}
      rows={docs.map((d: any) => {
        const a = docAbout(s, d);
        return {
          id: d.id,
          cells: [
            <Strong key="n">{d.name}</Strong>,
            ...(where
              ? [
                  a.href ? (
                    <Link key="w" href={a.href} className={LINK}>
                      {a.text}
                    </Link>
                  ) : (
                    a.text
                  ),
                ]
              : []),
            d.date ?? '',
            <More key="a" acts={[docAct(ui, d)]} />,
          ],
        };
      })}
    />
  );
}
export function DocsPage() {
  const ui = useUi();
  const { s } = ui;
  const docs = s.docs.map((d: any, i: number) => ({ d, i })).sort((a: any, b: any) => (a.d.date === b.d.date ? b.i - a.i : a.d.date < b.d.date ? 1 : -1)).map((x: any) => x.d);
  return (
    <Page title={VIEWS.docs} parent={houseOf(s)} main={s.transfer ? null : putDoc(ui, 'asset')}>
      <DocRows docs={docs} />
    </Page>
  );
}
