// 不動產的主頁，兩頁樣本第三棒：一欄。頁首一列（右邊是收入扣掉支出）→ 待辦（第一件最大）→ 單位（屋主來看的是每一戶現在怎樣）→ 要知道（長期的事，一件一句，細節點開才看）
// → 頁籤（現金帳、正在辦的事、文件、登記、經過）。規則函式沒有改，只換位置、字的大小與說法。
import { CalmPage, Knows, Lines, RowActs, Section, Sheet, SmallAct, TabHead, Timeline, flashOf, moment, type CalmTab, type Figure, type Heed, type Line, type Moment, type RowDo } from './calm';
import { None, Pairs, RowLink, Strong, Tag, caseStatus, docAbout, docAct, isDoing, isOver, putDoc } from './content';
import { Moved, saleLeft, saleLeftText, saleRows } from './sale';
import { COPY_MONTHS, HOLD, NO_END, R, agentHolds, beforeSale, book, caseName, cj, daysTo, goingOf, holderText, label, mandateStep, mineOf, mortgageOf, oldCopy, saleOf, seizureOf, shareText, termText, titleNo, byCase, caseOf, holderName, type Case, type Deposit, type State } from './store';
import { diffOf } from './undo';
import { PATH, VIEWS, casePath, useUi, viewPath, yuan, type Act, type Status, type Ui } from './ui';
import { leaseNow } from './lease-acts';
import { mandateActs } from './mandate-acts';
import { selling } from './title-acts';
import { entrust, infos, todosOf, unitDo, upcomingOf, whoLine, type Info, type Todo } from './unit-acts';

/* eslint-disable @typescript-eslint/no-explicit-any */
const about = (s: State) => cj(`${s.asset.address}${s.units.length > 1 ? `，${s.units.length} 個單位` : ''}`);
/** 頁首右邊的數字：收入扣掉支出。打開這一棟看到的第一個帳面數字（#1587），比內文大一級、比待辦小一級；按了打開「現金帳」看怎麼算的。還沒有收支就不寫。 */
/** 算進收入了、還在業者手上的錢。數字旁邊要寫，否則屋主會以為都在自己手上。 */
const awayNote = (s: State) => {
  const list = (s.cases as Case[]).filter((c) => c.type === 'mandate' && c.stage === 'signed').map((c) => ({ who: c.who, net: agentHolds(s, c).net as number })).filter((x) => x.net > 0);
  return list.length ? `其中 ${yuan(list.reduce((n, x) => n + x.net, 0))}還在${list.length === 1 ? list[0].who : '業者'}那裡` : undefined;
};
/** 頁首的數字。哪段時間的錢寫在標籤裡：是從持有到現在的合計，不是這個月或今年的。 */
const moneyOf = (s: State, flash?: string): Figure | null => (book(s).none ? null : { label: `${s.transfer ? '持有期間' : '從持有到現在'}，收入扣掉支出`, value: yuan(book(s).left), note: awayNote(s), tab: 'money', hint: '看怎麼算的', flash });
const facts = (s: State, old = false) =>
  [
    ['誰的', holderText(s)],
    ['誰在用', whoLine(s)],
    ['誰在管', R.manageSummary(s).replace(/自己管/g, '你自己管')],
    // 謄本舊了，這一格寫的可能已經不是現在的樣子
    ['有什麼限制', R.limits(s) + (old && oldCopy(s) ? `。謄本超過 ${COPY_MONTHS} 個月，可能已經不同` : '')],
  ] as const;
const unpaidMortgage = (s: State) => !!mortgageOf(s) && !(s.mortgageCleared && s.mortgageCleared <= s.today);

/** 幾天前，寫成人話：兩個月內寫天，一年內寫月，再久寫年。確切的日期寫在旁邊。 */
const ago = (days: number) => (days < 60 ? `${days} 天前` : days < 365 ? `${Math.floor(days / 30)} 個月前` : `${Math.floor(days / 365)} 年多前`);
/** 標題旁的標籤：只放現在的狀況。有抵押、謄本多久以前申請的是長期的事實，寫在「要知道」，這裡不重複。 */
function tagsOf(s: State): Status[] {
  return [
    ...(selling(s) ? [{ label: '等過戶', tone: 'warning' } as const] : []),
    ...(seizureOf(s) ? [{ label: '有查封', tone: 'error' } as const] : []),
    ...(s.recheck?.stage === 'review' ? [{ label: '新謄本核對中', tone: 'progress' } as const] : []),
  ];
}
/** 謄本太舊：寫多久以前申請的、超過幾個月，連結帶去換新的。兩頁用同一句。 */
export const copyHeed = (s: State): Heed[] => (oldCopy(s) ? [{ id: 'copy', lead: '謄本舊了', text: `${ago(-daysTo(s, s.title.printedOn))}申請的，內容可能已經不同。`, more: [`謄本是 ${s.title.printedOn} 申請的，超過 ${COPY_MONTHS} 個月。`], act: { label: '去換新謄本', name: '去換新謄本', href: PATH.title } }] : []);
/** 每一列都寫的事不用標籤，那一句已經說了。只有不正常的才用有顏色的標籤，而且一定有字。 */
const ODD: Partial<Record<Info['kind'] | 'staying', Status>> = {
  none: { label: '還沒登記', tone: 'warning' },
  lendLate: { label: '借人過期沒還', tone: 'error' },
  staying: { label: '租期滿了還住著', tone: 'warning' },
  overdue: { label: '租期過了還沒搬', tone: 'error' },
};

/* ---------- 單位：這一頁的主體，在頁籤上面，切到哪個頁籤都看得到 ---------- */
function Units({ ui, soonIds, changed }: { ui: Ui; soonIds: ReadonlySet<string>; changed: ReadonlySet<string> }) {
  const { s } = ui;
  const all = infos(s);
  // 等過戶：規則說不叫人把房子租出去，「出租」留在「其他」裡，不因為動作少就露出來
  const acts: RowDo[] = all.map((i) => {
    const { main, side, more } = unitDo(ui, i);
    return { main: main && { ...main, name: main.name ?? main.label }, rest: [side], more, tuck: selling(s) };
  });
  /** 每月租金：只有租期內的才寫。租期過了還住著的，那筆錢算什麼還沒定，不寫成租金。 */
  const rentOf = (i: Info) => (i.kind === 'leased' && !i.staying && i.lease ? `${i.lease.units.length > 1 ? '共 ' : ''}${yuan(i.lease.rent)}` : '');
  const rents = all.some((i) => rentOf(i));
  return (
    <Section title={VIEWS.units} note={cj(whoLine(s))}>
      <Sheet
        narrow
        acts={acts}
        head={['單位', '現在怎樣', ...(rents ? ['每月租金'] : []), '能做的事']}
        rows={all.map((i, k) => {
          const going = goingOf(s, i.id);
          const together = i.lease && i.lease.units.length > 1 ? `，和${label(s, i.lease.units.filter((u: string) => u !== i.id))}同一份租約` : '';
          // 租約快到期已經列在待辦：那一列也標出來，不用回頭對是哪一層
          const odd = ODD[i.staying ? 'staying' : i.kind] ?? (i.lease && soonIds.has(i.lease.id) ? ({ label: '租約快到期', tone: 'warning' } as const) : undefined);
          return {
            id: i.id,
            flash: flashOf(ui.store.last?.n, changed.has(i.id)),
            cells: [
              <Strong key="n">{i.name}</Strong>,
              // 誰在管只在不是自己管的時候寫：四列裡三列都是「你自己」，不用一欄
              <div key="t" className="flex flex-wrap items-center gap-x-2 gap-y-1">
                {odd && <Tag status={odd} />}
                <span>{cj([i.line + together + (i.agent ? `，${i.agent.who}在管` : ''), going && leaseNow(ui, going).headline, i.kind === 'empty' && !going && selling(s) && '等過戶，留給買方'].filter(Boolean).join('。'))}</span>
              </div>,
              ...(rents ? [rentOf(i)] : []),
              <RowActs key="a" name={i.name} {...acts[k]} />,
            ],
          };
        })}
      />
    </Section>
  );
}

/* ---------- 頁籤 ---------- */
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
  const out = l.expense + l.agent;
  const row = 'flex items-baseline justify-between gap-6 tabular-nums';
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-2">
      <div className="flex min-w-0 flex-1 basis-96 flex-col gap-3">
        {/* 像存摺一樣直著加減，金額靠右對齊。名稱就是算法，不用另外解釋「剩」的是什麼 */}
        <div data-slot="ledger" className="flex w-full max-w-md flex-col gap-1">
          {!l.none && (
            <>
              <p className={row}>
                <span>收入</span>
                <span>{yuan(l.income)}</span>
              </p>
              <p className={row}>
                <span>{l.agent ? `支出（其中付給業者 ${yuan(l.agent)}）` : '支出'}</span>
                <span>− {yuan(out)}</span>
              </p>
            </>
          )}
          <p data-slot="key-figure" className={`${row} font-semibold ${l.none ? '' : 'border-t pt-1'}`}>
            <span>收入扣掉支出</span>
            <span>{l.none ? '還沒有收支' : yuan(l.left)}</span>
          </p>
        </div>
        <p className="text-xs text-muted-foreground tabular-nums">
          {[!l.none && `從持有到 ${l.upTo} 記的帳，不是稅額。`, held > 0 && `另外保管押金 ${yuan(held)}，以後要還給承租人，不算在裡面。`].filter(Boolean).join('')}
        </p>
      </div>
      <div className="flex shrink-0 items-center gap-1">
        {!s.transfer && <SmallAct act={{ label: '記一筆', href: PATH.entry }} />}
        <SmallAct act={{ label: '看每一筆', name: `看每一筆：${VIEWS.money}`, href: viewPath('money') }} />
      </div>
    </div>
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
        <Sheet acts={docs.slice(0, DOCS_FIRST).map((d: any) => ({ main: docAct(ui, d) }))} head={['文件', '和什麼有關', '日期', '能做的事']} rows={docs.slice(0, DOCS_FIRST).map((d: any) => ({ id: d.id, cells: [<Strong key="n">{d.name}</Strong>, docAbout(s, d).text, d.date ?? '', <RowActs key="a" name={d.name} main={docAct(ui, d)} />] }))} />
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
      <TabHead note={cj(`依 ${t.printedOn} 的謄本${old ? '' : `，${n ? ago(n) : '今天'}申請的`}${ui.s.recheck?.stage === 'review' ? '。新謄本核對中' : ''}`)}>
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

/** 每個月都有的例行帳：業者記代管費、交來租金、你付代管費。 */
const ROUTINE = /記了\s*\d{4}-\d{2}\s*的代管費|交來\s*-?[\d,]+\s*元$|^你付給.+代管費/;
/**
 * 經過：每一件租約、委託、買賣自己記的，合在一起，新的在上面。
 * 同一件委託的例行帳有 3 筆以上時合成一筆，寫從哪個月到哪個月、共幾筆；每一筆在委託那一頁看。真正的變化（簽約、入住、收押金）一筆一筆列。
 */
function pastOf(s: State): Moment[] {
  const all = s.cases.flatMap((c: Case) => (c.log ?? []).map((x: { on: string; text: string }, i: number) => ({ c, x, i })));
  const routine = new Map<string, typeof all>();
  for (const e of all) if (ROUTINE.test(e.x.text)) routine.set(e.c.id, [...(routine.get(e.c.id) ?? []), e]);
  const merged = new Set([...routine.values()].filter((g) => g.length >= 3).flat());
  const one = all
    .filter((e: any) => !merged.has(e))
    .map(({ c, x, i }: any) => {
      const m = moment(`${c.id}-${i}`, x.on, x.text, { href: casePath(c) });
      return { m: { ...m, tag: cj(caseName(s, c) + (m.tag ? `，${m.tag}` : '')) }, i, at: x.on as string };
    });
  const sum = (g: any[], test: RegExp) => {
    const hit = g.filter((e) => test.test(e.x.text));
    return { n: hit.length, total: hit.reduce((t, e) => t + Number((e.x.text.match(/(-?[\d,]+)\s*元/)?.[1] ?? '0').replace(/,/g, '')), 0) };
  };
  const many = [...routine.values()]
    .filter((g) => g.length >= 3)
    .map((g: any) => {
      const days = g.map((e: any) => e.x.on).sort();
      const c = g[0].c;
      const [fee, got, paid] = [sum(g, /的代管費/), sum(g, /交來/), sum(g, /^你付給/)];
      const parts = [got.n && `交來租金 ${got.n} 筆共 ${R.money(got.total)} 元`, fee.n && `記代管費 ${fee.n} 筆共 ${R.money(fee.total)} 元`, paid.n && `你付代管費 ${paid.n} 筆共 ${R.money(paid.total)} 元`].filter(Boolean);
      // 日期那一格寫期間，不寫單一天；每一筆在委託那一頁
      return { m: { id: `${c.id}-routine`, date: `${days[0].slice(0, 7)} 到 ${days.at(-1).slice(0, 7)}`, title: `${c.who}每個月的帳`, note: parts.join('，'), tag: cj(`看每一筆：${caseName(s, c)}`), href: casePath(c) } as Moment, i: 0, at: days.at(-1) as string };
    });
  return [...many, ...one].sort((a, b) => (a.at === b.at ? b.i - a.i : a.at < b.at ? 1 : -1)).map((x) => x.m);
}
/** 現金帳排第一：單位已經在上面，打開頁面第一個看到的數字就是收入扣掉支出（#1587）。 */
const sharedTabs = (ui: Ui): CalmTab[] => [
  { key: 'money', label: VIEWS.money, content: <Money ui={ui} /> },
  { key: 'matters', label: VIEWS.matters, content: <Matters ui={ui} /> },
  { key: 'docs', label: VIEWS.docs, count: ui.s.docs.length, content: <Docs ui={ui} /> },
];
const pastTab = (s: State): CalmTab => ({ key: 'past', label: '經過', content: <Timeline past={pastOf(s)} empty="還沒有紀錄。" /> });

/** 賣掉之後：變成以前持有的，只能看。四項現況停在過戶前一刻。 */
function Sold() {
  const ui = useUi();
  const { s } = ui;
  const left = saleLeft(ui).all;
  const go: Act = { label: left ? '繼續辦交接' : '看賣掉的經過', href: PATH.sale };
  const diff = diffOf(ui.store.last?.before, s, () => 0);
  return (
    <CalmPage
      changed={diff.text}
      figure={moneyOf(s, flashOf(ui.store.last?.n, diff.money))}
      title={s.asset.name}
      tags={[{ label: '以前持有的', tone: 'neutral' }]}
      context={cj(`${about(s)}。${s.transfer.date} 過戶給買方了${left ? '' : '，交接都辦完了'}`)}
      second={left ? [] : [go]}
      top={left ? <Lines title="待辦" primary lines={[{ id: 'sale', title: `還有 ${left} 件要交接`, note: saleLeftText(ui).replace(/^還有 \d+ 件要交接：/, '').replace(/。$/, ''), main: go }]} /> : null}
      tabs={[
        {
          key: 'before',
          label: '賣掉以前',
          content: (
            <>
              <Moved ui={ui} />
              <Title ui={ui} s={beforeSale(s)} old />
            </>
          ),
        },
        ...sharedTabs(ui),
        pastTab(s),
      ]}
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
  // 查封已經列在待辦。抵押不用現在處理，但出租、賣掉都會受影響：一般文字寫在「要知道」，不用顏色
  const m = unpaidMortgage(s) ? mortgageOf(s) : undefined;
  const held = R.depositTotals(s).held;
  const deps = byCase(R.deposits(s).filter((d: Deposit) => d.held)).sort((a: Deposit, b: Deposit) => (a.units[0] < b.units[0] ? -1 : 1));
  const heeds: Heed[] = [
    ...(m ? [{ id: 'mortgage', lead: '有房貸抵押', text: '可以出租。賣掉時，過戶不會讓抵押消失。', more: [cj(`${m.who}，${m.on} 登記。`), '之後被拍賣時，抵押以後簽的租約可能被解除。'], act: { label: '看登記', name: '看登記：抵押', href: PATH.title } }] : []),
    // 押金是以後要還的錢：不能只寫在頁籤裡
    ...(held > 0 ? [{ id: 'deposit', lead: `保管押金 ${yuan(held)}`, text: '以後要還給承租人，不算在收入裡。', more: deps.map((d: Deposit) => cj(`${label(s, d.units)}${caseOf(s, d.caseId)!.who} ${yuan(d.amount)}，${holderName(s, d)}保管。`)) }] : []),
    ...copyHeed(s),
  ];
  // 接下來 90 天會到期的：一樣是要知道的事，有才寫
  // 已經列在待辦的（例如租約快到期）不再寫一次
  const listed = (href: string | null) => !!href && todos.some((t) => [href.split('/').at(-1), `${href.split('/').at(-1)}-soon`].includes(t.key));
  const soon: Heed[] = upcomingOf(s).filter((x) => !listed(x.href)).map((x) => ({ id: x.date + x.text, lead: `${x.date} 到期`, text: cj(`${x.text}，還有 ${x.days} 天。`), act: x.href ? { label: '去看', name: `去看：${x.text}`, href: x.href } : undefined }));
  const soonIds = new Set(todos.filter((t) => t.key.endsWith('-soon')).map((t) => t.key.slice(0, -5)));
  /** 剛在這一頁記了東西：哪裡變了。 */
  const diff = diffOf(ui.store.last?.before, s, (x) => todosOf({ ...ui, s: x }).length);
  const n = ui.store.last?.n;
  /** 待辦的一列。業者手上有錢要交給你（或你要補代管費）時：按鈕直接寫動作與金額，在這一頁就能記；說明只留這個金額怎麼來的。 */
  const lineOf = (t: Todo): Line => {
    const c = s.cases.find((x: Case) => x.type === 'mandate' && x.id === t.key && mandateStep(s, x) === 'running');
    const h = c && agentHolds(s, c);
    // 「收到之後再記」不能刪：只看按鈕，會以為按了錢就會進來
    if (c && h && h.net > 0) return { id: t.key, title: t.title, note: cj(`代收 ${h.periods} 的租金 ${R.money(h.rent)} 元${h.fee ? `，已經減掉代管費 ${R.money(h.fee)} 元` : ''}。收到之後再記。`), main: { ...mandateActs(ui, c).deliver, label: `記下收到 ${yuan(h.net)}`, name: cj(`記下收到 ${yuan(h.net)}：${caseName(s, c)}`) } };
    if (c && h && h.net < 0) return { id: t.key, title: t.title, note: cj(`${c.who}記了代管費 ${R.money(h.fee)} 元，代收的租金不夠扣。付了之後再記，付了才算進你的支出。`), main: { ...mandateActs(ui, c).pay, label: `記下付了 ${yuan(-h.net)}`, name: cj(`記下付了 ${yuan(-h.net)}：${caseName(s, c)}`) } };
    if (t.key === 'sale') return { id: t.key, title: t.title, note: `還有 ${saleRows(ui).filter((r) => !r.done).length} 件沒辦。過戶之後，回來記下日期。`, main: { ...t.main, label: '去辦賣掉的待辦', name: undefined } };
    // 要到另一頁才能辦的：寫出那一頁等著你按的動作，不寫「去處理」
    const main = t.what && t.main.label === '去處理' ? { ...t.main, label: `去辦：${t.what}`, name: `去辦：${t.what}：${t.title}` } : t.main;
    return { id: t.key, title: t.title, note: t.detail, main, menu: [t.side], more: t.more };
  };
  return (
    <CalmPage
      title={s.asset.name}
      changed={diff.text}
      tags={tagsOf(s)}
      context={about(s)}
      figure={moneyOf(s, flashOf(n, diff.money))}
      second={second}
      top={
        <>
          <Lines title="待辦" count={todos.length ? `${todos.length} 件` : undefined} primary empty="現在沒有待辦。" lines={todos.map(lineOf)} flash={flashOf(n, diff.text.some((x) => x.startsWith('待辦')))} />
          <Units ui={ui} soonIds={soonIds} changed={diff.units} />
          <Knows items={[...soon, ...heeds]} />
        </>
      }
      tabs={[...sharedTabs(ui), { key: 'title', label: '登記', content: <Title ui={ui} s={s} /> }, pastTab(s)]}
    />
  );
}
