import { lineOf, moneyOf } from './asset-view';
import { docAct } from './case-docs';
import { book, catOf, isOwnPrice, priceGaps, unpaidFees, type Brought } from './book';
import { R, agentHolds, caseOf, cj, creditOf, entryLock, label, saleOf, type Case, type Entry, type State } from './store';
import { ASSET_MONEY_HREF, PATH, casePath, fixPath, yuan, type Act, type Ui } from './ui';
import { backActOf, diffOf } from './undo';
import { todosOf } from './unit-acts';
import type { Block, Cell, Column, Heed, PageView, Row, RowDo, TabView } from './view';

// 現金帳（#1834，規格 #1587）：收過、付過什麼錢，一筆一列。由上而下：等你記的、怎麼算的、不算在裡面的、每一筆。
// 合計只問 book()，和資產主頁同一個來源；這裡不另外加總出第二個「收入扣掉支出」。

/* eslint-disable @typescript-eslint/no-explicit-any */
/** 算進「收入扣掉支出」的類別（#1587 的更正：押金與買賣另外列）。 */
export const COUNTED: readonly string[] = ['持有的收入', '持有的支出', '付給業者'];
const LEFT = '收入扣掉支出';
const FIRST = 10;

interface Kept {
  e: Entry;
  /** 記錯的和抵掉它的那一筆：留著看，不算進任何合計。 */
  off: boolean;
  /** 業者記了、你還沒付的代管費。 */
  unpaid: boolean;
  /** 自己記的，其實已經帶進來的是哪一筆。 */
  same?: Brought;
  counted: boolean;
}
/** 每一筆，新的在前；同一天的，後記的在前。 */
export function entriesOf(s: State, period = ''): Kept[] {
  const unpaid = unpaidFees(s);
  const { rows, same } = book(s, period);
  return rows
    .map((e: Entry, i: number) => ({ e, i, off: !!R.voided(s, e), unpaid: unpaid.has(e.id) }))
    .sort((a, b) => (a.e.date === b.e.date ? b.i - a.i : a.e.date < b.e.date ? 1 : -1))
    .map(({ e, off, unpaid: owe }) => ({ e, off, unpaid: owe, same: same.get(e.id), counted: !off && !owe && !same.has(e.id) && COUNTED.includes(e.cat) }));
}

function itemCell({ e, off, unpaid, same }: Kept): Cell {
  if (off) return { status: { label: e.fix === 'reverse' ? '用來抵掉' : '記錯的', tone: 'neutral' }, text: e.item };
  if (same) return { status: { label: '同一筆，只算一次', tone: 'neutral' }, text: `${e.item}。已經帶進來了：${same.text}` };
  if (unpaid) return { status: { label: '還沒付', tone: 'warning' }, text: e.item };
  if (e.mandateId && e.in && !e.settledOn) return { status: { label: '還在業者那裡', tone: 'warning' }, text: e.item };
  return { strong: e.item };
}

/** 一筆能做的事：自己記的能修正、附單據、拿掉；帶進來的回到來源。 */
const dropAct = ({ act }: Ui, e: Entry): Act => ({
  label: '拿掉這一筆',
  ask: () => ({ title: '拿掉這一筆？', text: `${e.item}，${yuan(e.in || e.out)}。會加一筆反方向的把它抵掉，兩筆都留著看，都不算進合計。`, ok: '拿掉這一筆', go: () => act([{ type: 'voidEntry', id: e.id }], `「${e.item}」拿掉了。`) }),
});
function actsOf(ui: Ui, { e, off, same }: Kept): RowDo | null {
  const { s, act } = ui;
  const paper = s.docs.find((d: any) => d.on === 'entry' && d.onId === e.id);
  const see: Act | null = paper ? { ...docAct(ui, paper), label: '看單據', name: `看單據：${e.item}` } : null;
  // 記錯的那一筆：拿掉或修正都從這裡改回來。用來抵掉的跟著它走
  if (off) return { main: e.fix === 'reverse' ? null : backActOf(ui, (a) => ['voidEntry', 'fixEntry'].includes(a.type) && a.id === e.id, e.item), rest: [see] };
  const other: Act | null = same || priceGaps(s).includes(e) ? { label: '不是同一筆', ask: () => ({ title: '是不同的兩筆？', text: `${e.item}，${yuan(e.in || e.out)}。之後兩筆都算。`, ok: '兩筆都算', go: () => act([{ type: 'notSame', id: e.id }], `「${e.item}」記成不是同一筆，兩筆都算。`) }) } : null;
  if (e.what === 'price') return { main: { label: '看買賣', name: '看買賣：賣價', href: PATH.sale } };
  if (entryLock(s, e)) {
    const c = e.caseId ? caseOf(s, e.caseId) : undefined;
    return { main: c ? { label: c.type === 'lease' ? '看合約' : c.type === 'mandate' ? '看委託' : '看買賣', name: `看來源：${e.item}`, href: casePath(c) } : null, rest: [see], more: other ? [other] : [] };
  }
  const attach: Act = {
    label: '附單據',
    name: `附單據：${e.item}`,
    ask: () => ({ title: '附上這一筆的單據', text: `${e.item}，${yuan(e.in || e.out)}。文件頁也找得到。`, fields: [{ id: 'file', label: '單據', kind: 'file' }], ok: '附上', go: (v) => act([{ type: 'putDoc', name: v.file, file: v.file, on: 'entry', onId: e.id }], `「${v.file}」附在「${e.item}」上了。`) }),
  };
  // 有單據時，「看單據」和「修正」一起露出來，不收進「其他」。房子賣掉以後文件只能看（規則檔）
  return { main: { label: '修正', name: `修正：${e.item}`, href: fixPath(e.id) }, rest: [see ?? (s.transfer ? null : attach)], more: [...(other ? [other] : []), dropAct(ui, e)], tuck: !!see };
}

function tableOf(ui: Ui, name: string, list: readonly Kept[], empty: string): Block[] {
  if (!list.length) return [{ kind: 'empty', text: empty }];
  const [got, paid] = [list.some((x) => x.e.in), list.some((x) => x.e.out)];
  const columns: Column[] = [{ label: '日期' }, { label: '項目' }, { label: '類別' }, { label: '記在哪' }, ...(got ? [{ label: '收到', right: true }] : []), ...(paid ? [{ label: '付出', right: true }] : [])];
  const rows = list.map((x): Row => ({
    id: x.e.id,
    name: x.e.item,
    cells: [x.e.date, itemCell(x), catOf(x.e), label(ui.s, x.e.units), ...(got ? [x.e.in ? yuan(x.e.in) : ''] : []), ...(paid ? [x.e.out ? yuan(x.e.out) : ''] : [])],
    acts: actsOf(ui, x),
  }));
  return [{ kind: 'table', name, columns, rows, first: FIRST }];
}

/** 不算進合計、但不能不知道的錢。told：上面「等你記的」已經寫了的委託，不再重複。 */
function apartHeeds(s: State, told: readonly string[]): Heed[] {
  const l = book(s);
  const held = R.depositTotals(s).held;
  const away = (s.cases as Case[]).filter((c) => c.type === 'mandate' && c.stage === 'signed' && !told.includes(c.id)).map((c) => ({ who: c.who as string, h: agentHolds(s, c) })).filter((x) => x.h.net > 0);
  const credit = (s.cases as Case[]).filter((c) => c.type === 'lease').map((c) => ({ c, n: creditOf(s, c) })).filter((x) => x.n > 0);
  return [
    ...away.map(({ who, h }) => ({ id: `away-${who}`, lead: `${yuan(h.net)}還在${who}那裡`, text: '業者代收的時候就算進收入了，還沒交給你。' })),
    ...(l.unpaid ? [{ id: 'unpaid', lead: `代管費 ${yuan(l.unpaid)}還沒付`, text: '業者記了，你還沒付。付了之後才算進支出。' }] : []),
    ...(held > 0 ? [{ id: 'deposit', lead: `保管押金 ${yuan(held)}`, text: s.transfer ? '不算在收入裡。合約還在的，要交給買方。已經搬走的，要退給承租人。' : '以後要還給承租人，不算在收入裡。', act: s.transfer ? { label: '去辦押金', href: PATH.sale } : undefined }] : []),
    ...credit.map(({ c, n }) => ({ id: `credit-${c.id}`, lead: cj(`${label(s, c.units)}${c.who}多付 ${yuan(n)}`), text: '先存著，以後要還或抵租金，不算在收入裡。' })),
  ];
}

/** 自己記的賣價和買賣上的不同。 */
export const priceHeeds = (ui: Ui): Heed[] =>
  priceGaps(ui.s).map((e) => ({ id: `price-${e.id}`, lead: '賣價有兩個金額', text: `你自己記的「${e.item}」是 ${yuan(e.in)}，買賣上寫 ${yuan(saleOf(ui.s)!.price)}。是同一筆的話，拿掉你記的那一筆。不是的話，在那一筆的「其他」選「不是同一筆」。`, act: { ...dropAct(ui, e), label: '拿掉我記的' } }));

/* ---------- 期間 ---------- */
export const isPeriod = (x?: string): x is string => /^20\d\d(-(0[1-9]|1[0-2]))?$/.test(x ?? '');
const periodName = (p: string) => (p.length === 4 ? `${p} 年` : `${p.slice(0, 4)} 年 ${Number(p.slice(5))} 月`);
/** 能選的期間：持有至今、有帳的每一年和每一個月，新的在前。 */
function periodPick(s: State, period: string): Extract<Block, { kind: 'pick' }> {
  const months = [...new Set([...book(s).rows.map((e: Entry) => e.date.slice(0, 7)), ...(period.length === 7 ? [period] : [])])].sort().reverse();
  const years = [...new Set([...months.map((m) => m.slice(0, 4)), ...(period ? [period.slice(0, 4)] : [])])].sort().reverse();
  const options = years.flatMap((y) => [y, ...months.filter((m) => m.startsWith(y))]).map((p) => ({ value: p, label: periodName(p) }));
  return { kind: 'pick', label: '期間', value: period || 'all', options: [{ value: 'all', label: s.transfer ? '整個持有期間' : '持有至今' }, ...options], href: (p) => (p === 'all' ? ASSET_MONEY_HREF : `${ASSET_MONEY_HREF}?period=${p}`) };
}

/** 等你記的錢：和資產主頁的待辦同一份，只留和錢有關的。 */
const moneyTodos = (ui: Ui) =>
  todosOf(ui).filter((t) => t.key.endsWith('-rent') || ui.s.cases.some((c: Case) => c.type === 'mandate' && c.id === t.key && agentHolds(ui.s, c).net !== 0));

/** 記完之後多寫一句：這一類不算進合計，或其實已經帶進來了，數字不動是對的。 */
function apartNote(ui: Ui): string[] {
  const { last } = ui.store;
  const known = last ? new Set(last.before.entries.map((e: Entry) => e.id)) : null;
  const twin = known && entriesOf(ui.s).find((x) => x.same && !known.has(x.e.id));
  if (twin) return [`和帶進來的「${twin.same!.text}」是同一筆，只算一次。不是的話，在那一筆的「其他」選「不是同一筆」`];
  const done = last?.actions[0] as { type: string; cat?: string } | undefined;
  return last && done && ['addEntry', 'fixEntry'].includes(done.type) && !COUNTED.includes(done.cat ?? '') && book(last.before).left === book(ui.s).left ? [`記在「${done.cat}」，不算進${LEFT}`] : [];
}

export function assetMoneyView(ui: Ui, period = ''): PageView {
  const { s } = ui;
  const l = book(s, period);
  const all = entriesOf(s, period);
  const some = book(s).rows.length > 0;
  const todos = moneyTodos(ui);
  const heeds = [...priceHeeds(ui), ...apartHeeds(s, todos.map((t) => t.key))];
  const only = (cats: readonly string[]) => all.filter((x) => x.counted && cats.includes(x.e.cat));
  const income = only(['持有的收入']);
  const spent = only(['持有的支出', '付給業者']);
  const apart = all.filter((x) => !x.off && !x.counted);
  const tab = (key: string, name: string, list: readonly Kept[], empty: string): TabView => ({ key, label: name, count: list.length, blocks: tableOf(ui, key, list, empty) });
  return {
    title: '現金帳',
    statuses: s.transfer ? [{ label: '以前持有的', tone: 'neutral' }] : [],
    context: cj(`${s.asset.name}${l.upTo ? `，記到 ${l.upTo}` : ''}。這是你自己的流水帳，不是稅額`),
    figure: l.none ? undefined : { ...moneyOf(s, period ? { value: period, label: periodName(period) } : undefined)!, link: undefined },
    primary: { label: '記一筆', href: PATH.entry },
    actions: [],
    menu: [],
    changed: [...diffOf(ui.store.last?.before, s, (x) => todosOf({ ...ui, s: x }).length).text, ...apartNote(ui)],
    main: [
      ...(some ? [periodPick(s, period)] : []),
      ...(todos.length ? [{ kind: 'todo', title: '等你記的', count: `${todos.length} 件`, hero: false, empty: '', lines: todos.map((t) => lineOf(ui, t)) } as const] : []),
      l.none
        ? { kind: 'empty', text: period ? `${periodName(period)}沒有算進收益的收支。` : all.length ? '還沒有算進收益的收支。' : '還沒有收支。買價、修繕、保險都可以記。租金會從合約自動帶進來。同一個組織的成員都看得到。' }
        : {
            kind: 'table',
            title: '怎麼算的',
            name: 'ledger',
            columns: [{ label: '項目' }, { label: '金額', right: true }],
            rows: [
              { id: 'in', name: '收入', cells: ['收入', yuan(l.income)] },
              { id: 'out', name: '支出', cells: ['持有的支出', `− ${yuan(l.expense)}`] },
              ...(l.agent ? [{ id: 'agent', name: '付給業者', cells: ['付給業者', `− ${yuan(l.agent)}`] }] : []),
            ],
            footer: [LEFT, yuan(l.left)],
          },
      ...(heeds.length ? [{ kind: 'heeds', title: '要知道', items: heeds } as const] : []),
    ],
    tabs: some
      ? [tab('all', '每一筆', all, '這段期間沒有收支。'), tab('in', '收入', income, '還沒有收入。'), tab('out', '支出', spent, '還沒有支出。'), tab('apart', '不算進去', apart, '沒有押金、買價或裝修這類另外算的錢。')]
      : [],
  };
}

/** 賣掉這棟的「賣的花費」：現金帳裡和這次買賣有關的那幾筆，同一份資料。賣價在頁首，不重複列。 */
export function saleCostsTab(ui: Ui, sale: Case): TabView {
  const list = entriesOf(ui.s).filter(({ e, off }) => !off && e.what !== 'price' && !isOwnPrice(e) && (e.cat === '賣出' || e.cat === '土地增值稅' || e.caseId === sale.id));
  return { key: 'costs', label: '賣的花費', count: list.length, blocks: [{ kind: 'head', acts: [{ label: '記一筆', href: PATH.entry }] }, ...tableOf(ui, 'costs', list, '還沒有花費。仲介費、土地增值稅記在現金帳，這裡也看得到。')] };
}
