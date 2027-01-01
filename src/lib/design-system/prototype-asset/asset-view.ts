import { caseStatus, docAbout, docAct, docsOf, isDoing, isOver, putDoc, spanOf } from './case-docs';
import { leaseNow } from './lease-acts';
import { mandateActs } from './mandate-acts';
import { movedBlocks } from './moved-view';
import { saleLeft, saleLeftText, saleRows } from './sale-rows';
import { COPY_MONTHS, HOLD, R, agentHolds, beforeSale, book, byCase, caseName, caseOf, cj, daysTo, goingOf, holderName, holderText, label, mandateStep, mineOf, mortgageOf, oldCopy, saleOf, seizureOf, shareText, titleNo, type Case, type Deposit, type State } from './store';
import { selling } from './title-acts';
import { PATH, VIEWS, casePath, viewPath, yuan, type Act, type Status, type Ui } from './ui';
import { backActOf, diffOf } from './undo';
import { entrust, infos, todosOf, unitDo, upcomingOf, whoLine, type Info, type Todo } from './unit-acts';
import { moment, type Block, type Heed, type Line, type Moment, type PageView, type Row, type TabView } from './view';

// 資產主頁的內容。由上而下：待辦、單位、要知道、頁籤（現金帳、正在辦的事、文件、登記、經過）。右上是收入扣掉支出。
// 內容與順序照 #1709 的樣本；數字全部問規則檔，這裡不自己算金額。

/* eslint-disable @typescript-eslint/no-explicit-any */
const about = (s: State) => cj(`${s.asset.address}${s.units.length > 1 ? `，${s.units.length} 個單位` : ''}`);

/** 算進收入了、還在業者手上的錢。數字旁邊要寫，否則會以為都在自己手上。 */
const awayNote = (s: State): string | undefined => {
  const list = (s.cases as Case[]).filter((c) => c.type === 'mandate' && c.stage === 'signed').map((c) => ({ who: c.who, net: agentHolds(s, c).net as number })).filter((x) => x.net > 0);
  return list.length ? `其中 ${yuan(list.reduce((n, x) => n + x.net, 0))}還在${list.length === 1 ? list[0].who : '業者'}那裡` : undefined;
};
/** 頁首的數字。哪段時間的錢寫在標籤裡。還沒有收支就不寫。 */
export const moneyOf = (s: State, period?: { value: string; label: string }): PageView['figure'] => {
  const l = book(s, period?.value);
  // 還在業者那裡的是現在的錢，只和持有至今的數字放在一起
  return l.none ? undefined : { label: `${period?.label ?? (s.transfer ? '持有期間' : '從持有到現在')}，收入扣掉支出`, value: yuan(l.left), note: period ? undefined : awayNote(s), link: { label: '看怎麼算的', tab: 'money' } };
};

/** 幾天前：兩個月內寫天，一年內寫月，再久寫年。 */
const ago = (days: number) => (days < 60 ? `${days} 天前` : days < 365 ? `${Math.floor(days / 30)} 個月前` : `${Math.floor(days / 365)} 年多前`);
/** 謄本太舊：兩頁用同一句。 */
export const copyHeed = (s: State): Heed[] => (oldCopy(s) ? [{ id: 'copy', lead: '謄本舊了', text: `${ago(-daysTo(s, s.title.printedOn))}申請的，內容可能已經不同。`, more: [`謄本是 ${s.title.printedOn} 申請的，超過 ${COPY_MONTHS} 個月。`], act: { label: '去換新謄本', href: PATH.title } }] : []);

/** 標題旁的標籤只放現在的狀況。長期的事實寫在「要知道」。 */
const statusesOf = (s: State): Status[] => [
  ...(selling(s) ? [{ label: '等過戶', tone: 'warning' } as const] : []),
  ...(seizureOf(s) ? [{ label: '有查封', tone: 'error' } as const] : []),
  ...(s.recheck?.stage === 'review' ? [{ label: '新謄本核對中', tone: 'progress' } as const] : []),
];

/** 只有不正常的才用標籤，正常的那一句已經說了。 */
const ODD: Partial<Record<Info['kind'] | 'staying', Status>> = {
  none: { label: '還沒登記', tone: 'warning' },
  lendLate: { label: '借人過期沒還', tone: 'error' },
  staying: { label: '租期滿了還住著', tone: 'warning' },
  overdue: { label: '租期過了還沒搬', tone: 'error' },
};

function unitsBlock(ui: Ui, soonIds: ReadonlySet<string>): Block {
  const { s } = ui;
  const all = infos(s);
  /** 每月租金：只有租期內的才寫。租期過了還住著的，那筆錢算什麼還沒定，不寫成租金。 */
  const rentOf = (i: Info) => (i.kind === 'leased' && !i.staying && i.lease ? `${i.lease.units.length > 1 ? '共 ' : ''}${yuan(i.lease.rent)}` : '');
  const rents = all.some((i) => rentOf(i));
  return {
    kind: 'table',
    title: VIEWS.units,
    note: cj(whoLine(s)),
    name: 'units',
    columns: [{ label: '單位' }, { label: '現在怎樣' }, ...(rents ? [{ label: '每月租金', right: true }] : [])],
    rows: all.map((i) => {
      const going = goingOf(s, i.id);
      const together = i.lease && i.lease.units.length > 1 ? `，和${label(s, i.lease.units.filter((u: string) => u !== i.id))}同一份合約` : '';
      // 快到期已經列在待辦：那一列也標出來，不用回頭對是哪一個單位
      const odd = ODD[i.staying ? 'staying' : i.kind] ?? (i.lease && soonIds.has(i.lease.id) ? ({ label: '合約快到期', tone: 'warning' } as const) : undefined);
      const text = cj([i.line + together + (i.agent ? `，${i.agent.who}在管` : ''), going && leaseNow(ui, going).headline, i.kind === 'empty' && !going && selling(s) && '等過戶，留給買方'].filter(Boolean).join('。'));
      const { main, side, more } = unitDo(ui, i);
      return { id: i.id, name: i.name, cells: [{ strong: i.name }, { status: odd, text }, ...(rents ? [rentOf(i)] : [])], acts: { main, rest: [side], more, tuck: selling(s) } };
    }),
  };
}

/* ---------- 頁籤 ---------- */
export const matterColumns = [{ label: '事情' }, { label: '狀況' }, { label: '對方' }, { label: '期間' }];
/** 做過的這一步是哪一件的：直接寫了編號，或是那一件的押金、分租金。 */
const aboutCase = (s: State, a: any): string | undefined => (a.dep ? R.deposits(s).find((d: any) => d.id === a.dep)?.caseId : a.split ? String(a.split).split('/')[0] : a.type === 'transfer' ? saleOf(s)?.id : a.type.endsWith('Entry') ? undefined : a.on === 'case' ? a.onId : a.id);
/** 一件合約、委託或買賣的一列。剛才在這一件記的，從這一列就能改回來。 */
export function matterRow(ui: Ui, c: Case): Row {
  const { s } = ui;
  const left = s.transfer && c.type === 'sale' ? saleLeft(ui).all : 0;
  return { id: c.id, name: caseName(s, c), cells: [{ href: casePath(c), text: caseName(s, c) }, { status: left ? { label: `已過戶，還有 ${left} 件要交接`, tone: 'warning' } : caseStatus(s, c), text: '' }, c.who || '還在找', spanOf(c)], acts: { main: backActOf(ui, (a) => aboutCase(s, a) === c.id, caseName(s, c)) } };
}
function mattersBlocks(ui: Ui): Block[] {
  const { s } = ui;
  const left = s.transfer ? saleLeft(ui).all : 0;
  const cases = [...s.cases].reverse().filter((c: Case) => !isOver(s, c) || isDoing(s, c) || (left && c.type === 'sale'));
  const past = s.cases.length - cases.length;
  return [
    { kind: 'head', note: cj(`現在的合約、委託與買賣 ${cases.length} 件${past ? `。以前的 ${past} 件在「看全部」` : ''}`), acts: [{ label: '看全部', name: `看全部：${VIEWS.matters}`, href: viewPath('matters') }] },
    cases.length
      ? {
          kind: 'table',
          name: 'matters',
          columns: matterColumns,
          rows: cases.map((c: Case) => matterRow(ui, c)),
        }
      : { kind: 'empty', text: '現在沒有合約、委託或買賣。' },
  ];
}
function moneyBlocks({ s }: Ui): Block[] {
  const l = book(s);
  const held = R.depositTotals(s).held;
  const out = l.expense + l.agent;
  const note = [!l.none && `從持有到 ${l.upTo} 記的帳，不是稅額。`, held > 0 && `另外保管押金 ${yuan(held)}，以後要還給承租人，不算在裡面。`].filter(Boolean).join('');
  return [
    { kind: 'head', note: note || undefined, acts: [...(s.transfer ? [] : [{ label: '記一筆', href: PATH.entry }]), { label: '看每一筆', name: `看每一筆：${VIEWS.money}`, href: viewPath('money') }] },
    l.none
      ? { kind: 'empty', text: '還沒有收支。' }
      : {
          kind: 'table',
          name: 'ledger',
          columns: [{ label: '項目' }, { label: '金額', right: true }],
          rows: [
            { id: 'in', name: '收入', cells: [{ href: `${viewPath('money')}?tab=in`, text: '收入' }, yuan(l.income)] },
            { id: 'out', name: '支出', cells: [{ href: `${viewPath('money')}?tab=out`, text: l.agent ? `支出（其中付給業者 ${yuan(l.agent)}）` : '支出' }, `− ${yuan(out)}`] },
          ],
          footer: ['收入扣掉支出', yuan(l.left)],
        },
  ];
}
const DOCS_FIRST = 5;
function docsBlocks(ui: Ui): Block[] {
  const { s } = ui;
  const docs = docsOf(s);
  return [
    { kind: 'head', note: docs.length > DOCS_FIRST ? `最近 ${DOCS_FIRST} 份` : undefined, acts: [...(s.transfer ? [] : [putDoc(ui, 'asset')]), { label: `看全部 ${docs.length} 份`, href: viewPath('docs') }] },
    docs.length
      ? {
          kind: 'table',
          name: 'docs',
          columns: [{ label: '文件' }, { label: '和什麼有關' }, { label: '日期' }],
          rows: docs.slice(0, DOCS_FIRST).map((d: any) => ({ id: d.id, name: d.name, cells: [{ strong: d.name }, docAbout(s, d).text, d.date ?? ''], acts: { main: docAct(ui, d) } })),
        }
      : { kind: 'empty', text: '還沒有文件。' },
  ];
}
function titleBlocks(ui: Ui, s: State, old = false): Block[] {
  const t = s.title;
  const me = mineOf(t);
  const n = -daysTo(ui.s, t.printedOn);
  return [
    { kind: 'head', note: cj(`依 ${t.printedOn} 的謄本${old ? '' : `，${n ? ago(n) : '今天'}申請的`}${ui.s.recheck?.stage === 'review' ? '。新謄本核對中' : ''}`), acts: [{ label: old ? '看以前的登記' : '看全部登記', href: PATH.title }] },
    {
      kind: 'facts',
      items: [
        ['誰的', holderText(s)],
        ['誰在用', whoLine(s)],
        ['誰在管', R.manageSummary(s).replace(/自己管/g, '你自己管')],
        // 謄本舊了，這一格寫的可能已經不是現在的樣子
        ['有什麼限制', R.limits(s) + (!old && oldCopy(s) ? `。謄本超過 ${COPY_MONTHS} 個月，可能已經不同` : '')],
        ['怎麼持有', HOLD[t.hold as keyof typeof HOLD]],
        ['你的應有部分', t.hold === 'joint' ? '沒有分開算' : shareText(me)],
        ['哪天登記給你', `${me.on}，${me.cause}`],
        ['建號', titleNo(s.asset)],
      ],
    },
  ];
}

/** 每個月都有的例行帳：業者記代管費、交來租金、你付代管費。 */
const ROUTINE = /記了\s*\d{4}-\d{2}\s*的代管費|交來\s*-?[\d,]+\s*元$|^你付給.+代管費/;
/** 經過：每一件自己記的，合在一起，新的在上面。同一件委託的例行帳有 3 筆以上時合成一筆。 */
export function pastOf(s: State): Moment[] {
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
      return { m: { id: `${c.id}-routine`, date: `${days[0].slice(0, 7)} 到 ${days.at(-1).slice(0, 7)}`, title: `${c.who}每個月的帳`, note: parts.join('，'), tag: cj(`看每一筆：${caseName(s, c)}`), href: casePath(c) } as Moment, i: 0, at: days.at(-1) as string };
    });
  return [...many, ...one].sort((a, b) => (a.at === b.at ? b.i - a.i : a.at < b.at ? 1 : -1)).map((x) => x.m);
}
export const pastTab = (s: State): TabView => {
  const items = pastOf(s);
  return { key: 'past', label: '經過', blocks: [items.length ? { kind: 'past', items } : { kind: 'empty', text: '還沒有紀錄。' }] };
};
/** 現金帳排第一：打開頁面先看得到收入扣掉支出怎麼算的（#1587）。 */
const sharedTabs = (ui: Ui): TabView[] => [
  { key: 'money', label: VIEWS.money, blocks: moneyBlocks(ui) },
  { key: 'matters', label: VIEWS.matters, blocks: mattersBlocks(ui) },
  { key: 'docs', label: VIEWS.docs, count: ui.s.docs.length, blocks: docsBlocks(ui) },
];

/** 過戶之後還要交接的：待辦只剩這一列。 */
export function soldTodo(ui: Ui): Line[] {
  const left = saleLeft(ui).all;
  return left ? [{ id: 'sale', title: `還有 ${left} 件要交接`, note: saleLeftText(ui).replace(/^還有 \d+ 件要交接：/, '').replace(/。$/, ''), main: { label: '繼續辦交接', href: PATH.sale } }] : [];
}
/** 賣掉之後：變成以前持有的，只能看。四項現況停在過戶前一刻。 */
function soldView(ui: Ui): PageView {
  const { s } = ui;
  const left = saleLeft(ui).all;
  const go: Act = { label: '看賣掉的經過', href: PATH.sale };
  return {
    title: s.asset.name,
    statuses: [{ label: '以前持有的', tone: 'neutral' }],
    context: cj(`${about(s)}。${s.transfer.date} 過戶給買方了${left ? '' : '，交接都辦完了'}`),
    figure: moneyOf(s),
    actions: left ? [] : [go],
    menu: [],
    changed: diffOf(ui.store.last?.before, s, () => 0).text,
    main: left ? [{ kind: 'todo', title: '待辦', hero: true, empty: '現在沒有待辦。', lines: soldTodo(ui) }] : [],
    tabs: [{ key: 'before', label: '賣掉以前', blocks: [...movedBlocks(ui, false), ...titleBlocks(ui, beforeSale(s), true)] }, ...sharedTabs(ui), pastTab(s)],
  };
}

/** 待辦的一列。業者手上有錢要交給你（或你要補代管費）時，按鈕直接寫動作與金額，在這一頁就能記。 */
export function lineOf(ui: Ui, t: Todo): Line {
  const { s } = ui;
  const c = s.cases.find((x: Case) => x.type === 'mandate' && x.id === t.key && mandateStep(s, x) === 'running');
  const h = c && agentHolds(s, c);
  // 「收到之後再記」不能刪：只看按鈕，會以為按了錢就會進來
  if (c && h && h.net > 0) return { id: t.key, title: t.title, note: cj(`代收 ${h.periods} 的租金 ${R.money(h.rent)} 元${h.fee ? `，已經減掉代管費 ${R.money(h.fee)} 元` : ''}。收到之後再記。`), main: { ...mandateActs(ui, c).deliver, label: `記下收到 ${yuan(h.net)}`, name: cj(`記下收到 ${yuan(h.net)}：${caseName(s, c)}`) } };
  if (c && h && h.net < 0) return { id: t.key, title: t.title, note: cj(`${c.who}記了代管費 ${R.money(h.fee)} 元，代收的租金不夠扣。付了之後再記，付了才算進你的支出。`), main: { ...mandateActs(ui, c).pay, label: `記下付了 ${yuan(-h.net)}`, name: cj(`記下付了 ${yuan(-h.net)}：${caseName(s, c)}`) } };
  if (t.key === 'sale') return { id: t.key, title: t.title, note: `還有 ${saleRows(ui).filter((r) => !r.done).length} 件沒辦。過戶之後，回來記下日期。`, main: { ...t.main, label: '去辦賣掉的待辦', name: undefined } };
  // 要到另一頁才能辦的：寫出那一頁等著你按的動作，不寫「去處理」
  const main = t.what && t.main.label === '去處理' ? { ...t.main, label: `去辦：${t.what}`, name: `去辦：${t.what}：${t.title}` } : t.main;
  return { id: t.key, title: t.title, note: t.detail, main, rest: [t.side], more: t.more };
}

export function assetHomeView(ui: Ui): PageView {
  const { s } = ui;
  if (s.transfer) return soldView(ui);
  const todos = todosOf(ui);
  const none = infos(s).filter((i) => i.kind === 'none').length;
  // 抵押不用現在處理，但出租、賣掉都會受影響：寫在「要知道」
  const mortgage = mortgageOf(s);
  const unpaid = mortgage && !(s.mortgageCleared && s.mortgageCleared <= s.today) ? mortgage : undefined;
  const held = R.depositTotals(s).held;
  const deps = byCase(R.deposits(s).filter((d: Deposit) => d.held)).sort((a: Deposit, b: Deposit) => (a.units[0] < b.units[0] ? -1 : 1));
  // 接下來 90 天會到期的，已經列在待辦的不再寫一次
  const listed = (href: string | null) => !!href && todos.some((t) => [href.split('/').at(-1), `${href.split('/').at(-1)}-soon`].includes(t.key));
  const heeds: Heed[] = [
    ...upcomingOf(s).filter((x) => !listed(x.href)).map((x) => ({ id: x.date + x.text, lead: `${x.date} 到期`, text: cj(`${x.text}，還有 ${x.days} 天。`), act: x.href ? { label: '去看', name: `去看：${x.text}`, href: x.href } : undefined })),
    ...(unpaid ? [{ id: 'mortgage', lead: '有房貸抵押', text: '可以出租。賣掉時，過戶不會讓抵押消失。', more: [cj(`${unpaid.who}，${unpaid.on} 登記。`), '之後被拍賣時，抵押以後簽的合約可能被解除。'], act: { label: '看登記', name: '看登記：抵押', href: PATH.title } }] : []),
    // 押金是以後要還的錢，不能只寫在頁籤裡
    ...(held > 0 ? [{ id: 'deposit', lead: `保管押金 ${yuan(held)}`, text: '以後要還給承租人，不算在收入裡。', more: deps.map((d: Deposit) => cj(`${label(s, d.units)}${caseOf(s, d.caseId)!.who} ${yuan(d.amount)}，${holderName(s, d)}保管。`)) }] : []),
    ...copyHeed(s),
  ];
  return {
    title: s.asset.name,
    statuses: statusesOf(s),
    context: about(s),
    figure: moneyOf(s),
    actions: [...(none > 1 ? [{ label: '登記誰在用', href: PATH.who }] : []), entrust(ui), { label: saleOf(s) ? '看賣掉的經過' : `賣掉這${s.units.length > 1 ? '棟' : '間'}`, href: PATH.sale }],
    menu: [],
    changed: diffOf(ui.store.last?.before, s, (x) => todosOf({ ...ui, s: x }).length).text,
    main: [
      { kind: 'todo', title: '待辦', count: todos.length ? `${todos.length} 件` : undefined, hero: true, empty: '現在沒有待辦。', lines: todos.map((t) => lineOf(ui, t)) },
      unitsBlock(ui, new Set(todos.filter((t) => t.key.endsWith('-soon')).map((t) => t.key.slice(0, -5)))),
      ...(heeds.length ? [{ kind: 'heeds', title: '要知道', items: heeds } as const] : []),
    ],
    tabs: [...sharedTabs(ui), { key: 'title', label: '登記', blocks: titleBlocks(ui, s) }, pastTab(s)],
  };
}
