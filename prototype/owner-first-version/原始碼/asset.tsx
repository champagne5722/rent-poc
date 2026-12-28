// 不動產的主頁，兩頁樣本的排法：頁首一列講現在怎樣與「剩多少」，要處理的事與要留意固定在分頁上面，
// 其他內容一次看一種（單位、正在辦的事、現金帳、文件、登記），右邊一張卡是接下來 90 天與經過。
import { HouseIcon } from 'lucide-react';
import { CalmPage, Heeds, Lines, RowMenu, Sheet, SmallAct, TabHead, Timeline, moment, type CalmTab, type Heed, type Moment } from './calm';
import { None, Pairs, RowLink, Strong, Tag, caseStatus, docAbout, docAct, isDoing, isOver, putDoc } from './content';
import { Moved, saleLeft, saleLeftText } from './sale';
import { COPY_MONTHS, HOLD, NO_END, R, beforeSale, book, caseName, cj, daysTo, goingOf, holderText, label, mineOf, mortgageOf, oldCopy, saleOf, seizureOf, shareText, termText, titleNo, type Case, type State } from './store';
import { PATH, VIEWS, casePath, useUi, viewPath, yuan, type Act, type Status, type Ui } from './ui';
import { leaseNow } from './lease-acts';
import { selling } from './title-acts';
import { entrust, infos, todosOf, unitDo, upcomingOf, whoLine, type Info } from './unit-acts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const about = (s: State) => cj(`${s.asset.address}${s.units.length > 1 ? `，${s.units.length} 個單位` : ''}`);
const facts = (s: State, old = false) =>
  [
    ['誰的', holderText(s)],
    ['誰在用', whoLine(s)],
    ['誰在管', R.manageSummary(s).replace(/自己管/g, '你自己管')],
    // 謄本舊了，這一格寫的可能已經不是現在的樣子
    ['有什麼限制', R.limits(s) + (old && oldCopy(s) ? `。謄本超過 ${COPY_MONTHS} 個月，可能已經不同` : '')],
  ] as const;
const unpaidMortgage = (s: State) => !!mortgageOf(s) && !(s.mortgageCleared && s.mortgageCleared <= s.today);

/** 頁首的關鍵數字：剩多少（#1587），持有至今的收入減支出。押金與買賣的錢不算在內。 */
function leftOf(s: State) {
  const l = book(s);
  // 三個數字和「現金帳」分頁、現金帳那一頁寫的是同一組，不用心算
  return l.none ? { label: '剩多少', value: '還沒有收支' } : { label: '剩多少', value: yuan(l.left), note: `持有至今：收入 ${R.money(l.income)}，支出 ${R.money(l.expense)}${l.agent ? `，付給業者 ${R.money(l.agent)}` : ''}` };
}
/** 標題旁的標籤：這間房子現在怎樣。 */
function tagsOf(s: State): Status[] {
  return [
    ...(selling(s) ? [{ label: '等過戶', tone: 'warning' } as const] : []),
    ...(seizureOf(s) ? [{ label: '有查封', tone: 'error' } as const] : []),
    ...(unpaidMortgage(s) ? [{ label: '有房貸抵押', tone: 'neutral' } as const] : []),
    ...(s.recheck?.stage === 'review' ? [{ label: '新謄本核對中', tone: 'progress' } as const] : []),
    ...(oldCopy(s) ? [{ label: `謄本超過 ${COPY_MONTHS} 個月`, tone: 'warning' } as const] : []),
  ];
}
/** 謄本太舊：寫幾天前申請的、超過幾個月，按鈕帶去換新的。兩頁用同一句。 */
export const copyHeed = (s: State): Heed[] => (oldCopy(s) ? [{ id: 'copy', text: `謄本是 ${-daysTo(s, s.title.printedOn)} 天前申請的（${s.title.printedOn}），超過 ${COPY_MONTHS} 個月，內容可能已經不同。`, act: { label: '去換新謄本', name: '去換新謄本', href: PATH.title } }] : []);
const USE: Record<Info['kind'] | 'staying', Status> = {
  none: { label: '還沒登記', tone: 'warning' },
  self: { label: '自己住', tone: 'neutral' },
  lend: { label: '借人', tone: 'neutral' },
  lendLate: { label: '借人過期沒還', tone: 'error' },
  empty: { label: '沒有人用', tone: 'neutral' },
  leased: { label: '出租', tone: 'success' },
  staying: { label: '租期滿了還住著', tone: 'warning' },
  overdue: { label: '租期過了還沒搬', tone: 'error' },
};

/* ---------- 分頁 ---------- */
function Units({ ui }: { ui: Ui }) {
  const { s } = ui;
  return (
    <Sheet
      head={['單位', '現在怎樣', '誰在管', '能做的事']}
      rows={infos(s).map((i) => {
        const { main, side, more } = unitDo(ui, i);
        const going = goingOf(s, i.id);
        const together = i.lease && i.lease.units.length > 1 ? `，和${label(s, i.lease.units.filter((u: string) => u !== i.id))}同一份租約` : '';
        return {
          id: i.id,
          cells: [
            <Strong key="n">{i.name}</Strong>,
            // 標籤和那一句寫在同一格：標籤掃得快，句子說是誰、到哪天
            <div key="t" className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <Tag status={USE[i.staying ? 'staying' : i.kind]} />
              <span>{cj([i.line + together, going && leaseNow(ui, going).headline, i.kind === 'empty' && !going && selling(s) && '等過戶，留給買方'].filter(Boolean).join('。'))}</span>
            </div>,
            i.agent ? i.agent.who : '你自己',
            <RowMenu key="a" name={i.name} acts={[main && { ...main, name: main.name ?? main.label }, side]} more={more} />,
          ],
        };
      })}
    />
  );
}
function Matters({ ui }: { ui: Ui }) {
  const { s } = ui;
  const left = s.transfer ? saleLeft(ui).all : 0;
  const cases = [...s.cases].reverse().filter((c: Case) => !isOver(s, c) || isDoing(s, c) || (left && c.type === 'sale'));
  const past = s.cases.length - cases.length;
  return (
    <>
      <TabHead note={cj(`現在的租約、委託與買賣 ${cases.length} 件${past ? `。以前的 ${past} 件在「${VIEWS.matters}」那一頁` : ''}`)}>
        <SmallAct act={{ label: '看全部', name: `看全部：${VIEWS.matters}`, href: viewPath('matters') }} />
      </TabHead>
      {cases.length ? (
        <Sheet
          head={['事情', '狀況', '對方', '期間']}
          rows={cases.map((c: Case) => ({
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
      ) : (
        <None>現在沒有租約、委託或買賣。</None>
      )}
    </>
  );
}
function Money({ ui }: { ui: Ui }) {
  const { s } = ui;
  const l = book(s);
  const held = R.depositTotals(s).held;
  return (
    <>
      <TabHead note={l.none ? undefined : `帳記到 ${l.upTo}。不是稅額`}>
        {!s.transfer && <SmallAct act={{ label: '記一筆', href: PATH.entry }} />}
        <SmallAct act={{ label: '看每一筆', name: `看每一筆：${VIEWS.money}`, href: viewPath('money') }} />
      </TabHead>
      {l.none ? <None>還沒有收支。</None> : <Pairs items={[['持有的收入', yuan(l.income)], ['持有的支出', yuan(l.expense)], ['付給業者', yuan(l.agent)], ['剩多少', yuan(l.left)]]} />}
      {held > 0 && <p className="tabular-nums">另外保管押金 {yuan(held)}，以後要還給承租人，不算在裡面。</p>}
    </>
  );
}
const DOCS_FIRST = 5;
function Docs({ ui }: { ui: Ui }) {
  const { s } = ui;
  const docs = s.docs.map((d: any, i: number) => ({ d, i })).sort((a: any, b: any) => (a.d.date === b.d.date ? b.i - a.i : a.d.date < b.d.date ? 1 : -1)).map((x: any) => x.d);
  return (
    <>
      <TabHead note={docs.length > DOCS_FIRST ? `最近 ${DOCS_FIRST} 份` : undefined}>
        {!s.transfer && <SmallAct act={putDoc(ui, 'asset')} />}
        <SmallAct act={{ label: `看全部 ${docs.length} 份`, href: viewPath('docs') }} />
      </TabHead>
      {docs.length ? (
        <Sheet head={['文件', '和什麼有關', '日期', '能做的事']} rows={docs.slice(0, DOCS_FIRST).map((d: any) => ({ id: d.id, cells: [<Strong key="n">{d.name}</Strong>, docAbout(s, d).text, d.date ?? '', <RowMenu key="a" name={d.name} acts={[docAct(ui, d)]} />] }))} />
      ) : (
        <None>還沒有文件。</None>
      )}
    </>
  );
}
function Title({ ui, s, old }: { ui: Ui; s: State; old?: boolean }) {
  const t = s.title;
  const me = mineOf(t);
  const n = -daysTo(ui.s, t.printedOn);
  return (
    <>
      <TabHead note={cj(`依 ${t.printedOn} 的謄本${old ? '' : `，${n ? `${n} 天前` : '今天'}申請的`}${ui.s.recheck?.stage === 'review' ? '。新謄本核對中' : ''}`)}>
        <SmallAct act={{ label: old ? '看以前的登記' : '看全部登記', href: PATH.title }} />
      </TabHead>
      <Pairs items={facts(s, !old)} />
      <Pairs
        items={[
          ['怎麼持有', HOLD[t.hold as keyof typeof HOLD]],
          ['你的應有部分（持分）', t.hold === 'joint' ? '沒有分開算' : shareText(me)],
          ['哪天登記給你', `${me.on}，${me.cause}`],
          ['建號（房子的編號）', titleNo(s.asset)],
        ]}
      />
    </>
  );
}

/** 右邊那張卡的經過：每一件租約、委託、買賣自己記的，合在一起，新的在上面。 */
function pastOf(s: State): Moment[] {
  return s.cases
    .flatMap((c: Case) => (c.log ?? []).map((x: { on: string; text: string }, i: number) => ({ c, x, i })))
    .sort((a: any, b: any) => (a.x.on === b.x.on ? b.i - a.i : a.x.on < b.x.on ? 1 : -1))
    .map(({ c, x, i }: any) => {
      const m = moment(`${c.id}-${i}`, x.on, x.text, { href: casePath(c) });
      return { ...m, tag: cj(caseName(s, c) + (m.tag ? `，${m.tag}` : '')) };
    });
}
const sharedTabs = (ui: Ui): CalmTab[] => [
  { key: 'matters', label: VIEWS.matters, content: <Matters ui={ui} /> },
  { key: 'money', label: VIEWS.money, content: <Money ui={ui} /> },
  { key: 'docs', label: VIEWS.docs, count: ui.s.docs.length, content: <Docs ui={ui} /> },
];

/** 賣掉之後：變成以前持有的，只能看。四項現況停在過戶前一刻。 */
function Sold() {
  const ui = useUi();
  const { s } = ui;
  const left = saleLeft(ui).all;
  const go: Act = { label: left ? '繼續辦交接' : '看賣掉的經過', href: PATH.sale };
  return (
    <CalmPage
      icon={<HouseIcon />}
      title={s.asset.name}
      code={titleNo(s.asset)}
      tags={[{ label: '以前持有的', tone: 'neutral' }]}
      context={cj(`${about(s)}。${s.transfer.date} 過戶給買方了${left ? '' : '，交接都辦完了'}`)}
      figure={leftOf(s)}
      second={left ? [] : [go]}
      top={left ? <Lines title="要處理的事" primary lines={[{ id: 'sale', title: `還有 ${left} 件要交接`, note: saleLeftText(ui).replace(/^還有 \d+ 件要交接：/, '').replace(/。$/, ''), main: go }]} /> : null}
      tabs={[
        {
          key: 'before',
          label: '賣掉以前的樣子',
          content: (
            <>
              <Moved ui={ui} />
              <Title ui={ui} s={beforeSale(s)} old />
            </>
          ),
        },
        ...sharedTabs(ui),
      ]}
      aside={<Timeline past={pastOf(s)} empty="還沒有紀錄。" />}
    />
  );
}

export function AssetPage() {
  const ui = useUi();
  const { s } = ui;
  if (s.transfer) return <Sold />;
  const todos = todosOf(ui);
  const all = infos(s);
  const none = all.filter((i) => i.kind === 'none').length;
  const second: Act[] = [...(none > 1 ? [{ label: '登記誰在用', href: PATH.who }] : []), entrust(ui), { label: saleOf(s) ? '看賣掉的經過' : `賣掉這${s.units.length > 1 ? '棟' : '間'}`, href: PATH.sale }];
  // 查封已經列在要處理的事。抵押不用現在處理，但出租、賣掉都會受影響，所以和謄本太舊一起寫在最上面
  const m = unpaidMortgage(s) ? mortgageOf(s) : undefined;
  const heeds: Heed[] = [...(m ? [{ id: 'mortgage', text: cj(`有房貸抵押（${m.who}，${m.on} 登記）。可以出租；之後被拍賣時，抵押以後簽的租約可能被解除。賣掉時，過戶不會讓抵押消失。`), act: { label: '看登記', name: '看登記：抵押', href: PATH.title } }] : []), ...copyHeed(s)];
  const soon: Moment[] = upcomingOf(s).map((x) => ({ id: x.date + x.text, date: x.date, title: x.text, note: `還有 ${x.days} 天`, href: x.href ?? undefined }));
  return (
    <CalmPage
      icon={<HouseIcon />}
      title={s.asset.name}
      code={titleNo(s.asset)}
      tags={tagsOf(s)}
      context={cj(`${about(s)}。${whoLine(s)}`)}
      figure={leftOf(s)}
      second={second}
      top={
        <>
          <Heeds items={heeds} />
          <Lines title="要處理的事" count={todos.length ? `${todos.length} 件` : undefined} primary first={6} empty="現在沒有要處理的事。" lines={todos.map((t) => ({ id: t.key, title: t.title, note: t.detail, main: t.main, menu: [t.side], more: t.more }))} />
        </>
      }
      tabs={[{ key: 'units', label: VIEWS.units, count: all.length, content: <Units ui={ui} /> }, ...sharedTabs(ui), { key: 'title', label: '登記', content: <Title ui={ui} s={s} /> }]}
      aside={<Timeline soon={soon} past={pastOf(s)} empty="還沒有紀錄。" first={5} />}
    />
  );
}
