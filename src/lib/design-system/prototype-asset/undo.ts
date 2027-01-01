// 剛記下的那一筆怎麼改回來：回到記之前的整份樣子，帳、款項、保管人、文件一起回去。
// 記完之後哪些地方變了，也在這裡比：拿記之前和記之後的狀態各算一次，不另外猜。
import { UNDOABLE, type Past } from './history';
import { R, book, cj, type Case, type Deposit, type State } from './store';
import { infos } from './unit-acts';
import { yuan, type Act, type Ui } from './ui';

/** 剛才那幾個動作改回來之後的樣子；有任何一個不給改回來就回 null（畫面不放「改回來」）。 */
export const undoLast = (before: State, actions: readonly object[]): State | null => (actions.length && actions.every((a) => UNDOABLE.has((a as { type: string }).type)) ? before : null);
/** 日期、賣價、證明都要重填的那兩種：改回來以前先問一次。其他的就在剛記完的那一行，按了直接改回來。 */
export const HEAVY = ['sell', 'transfer'];

/* ---------- 換頁、或後來又做了別的，仍然改得回來 ---------- */
/** 在畫面上做過的一件。 */
export interface Done {
  batch: number;
  on: string;
  say: string;
  actions: readonly Past['action'][];
}
/** 做過、還能改回來的每一件，新的在前。起點資料本來就有的不算。 */
export function doneOf(s: State): Done[] {
  const out = new Map<number, Done>();
  for (const x of (s.history ?? []) as Past[]) if (x.batch && x.say) out.set(x.batch, { batch: x.batch, on: x.before.today, say: x.say, actions: [...(out.get(x.batch)?.actions ?? []), x.action] });
  return [...out.values()].filter((x) => x.actions.every((a) => UNDOABLE.has(a.type))).reverse();
}
const TAKE_BACK = '只還原這一件，後來記的都留著。後來有別的事要靠它時，會先說是哪一件。';
const back = (ui: Ui, x: Done) => ui.act([{ type: 'takeBack', batch: x.batch }], `改回來了：${x.say}`);
/** 某一列旁邊的「改回來」：和這一列有關、最近做的那一件。 */
export function backActOf(ui: Ui, mine: (a: Past['action']) => boolean, name: string): Act | null {
  const x = doneOf(ui.s).find((d) => d.actions.some(mine));
  return x ? { label: '改回來', name: `改回來：${name}`, ask: () => ({ title: '把這一件改回來？', text: `${x.say}。${TAKE_BACK}`, ok: '改回來', go: () => back(ui, x) }) } : null;
}
/** 每一頁頁首「其他」裡的同一顆：做過的事不管在哪一頁記的，都從這裡改得回來。 */
export function backMenu(ui: Ui): Act[] {
  const list = doneOf(ui.s);
  if (!list.length) return [];
  const step = (batch: string) => list.find((x) => String(x.batch) === batch)!;
  return [{ label: '改回之前記的', ask: () => ({ title: '要改回哪一件？', text: TAKE_BACK, fields: [{ id: 'step', label: '哪一件', kind: 'select', options: list.map((x) => ({ value: String(x.batch), label: `${x.on} ${x.say}` })) }], init: { step: String(list[0].batch) }, ok: '改回來', go: (v) => back(ui, step(v.step)) }) }];
}

export interface Diff {
  /** 變了的單位（單位表那一列亮一下）。 */
  units: ReadonlySet<string>;
  /** 收入扣掉支出變了沒。 */
  money: boolean;
  /** 一句一件，寫從什麼變成什麼。 */
  text: string[];
}
const NOTHING: Diff = { units: new Set(), money: false, text: [] };
/** 記之前和記之後，這一頁看得到的有哪裡不同。left：還有幾件待辦，兩頁各自的算法。 */
export function diffOf(before: State | undefined, now: State, left: (s: State) => number): Diff {
  if (!before || before.asset?.stage !== now.asset?.stage || !now.units?.length) return NOTHING;
  const old = infos(before);
  const units = infos(now).filter((u) => old.some((x) => x.id === u.id && x.line !== u.line));
  const [a, b] = [left(before), left(now)];
  const [m, n] = [book(before), book(now)];
  const where = (s: State) => new Map(R.deposits(s).map((d: Deposit) => [d.id, d]));
  const [d0, d1] = [where(before), where(now)] as Map<string, Deposit>[];
  const moved = [...d1].filter(([id, d]) => d0.get(id) && d0.get(id)!.at !== d.at).map(([, d]) => d);
  const HAND = { agent: '在業者手上', seller: '在你手上', buyer: '交給買方了', tenant: '退給承租人了' } as Record<string, string>;
  const money = m.left !== n.left;
  return {
    units: new Set(units.map((u) => u.id)),
    money,
    text: [
      a !== b && (b ? `待辦從 ${a} 件變成 ${b} 件` : `待辦從 ${a} 件變成都辦好了`),
      ...units.slice(0, 2).map((u) => cj(`${u.name}現在是「${u.line}」`)),
      ...moved.slice(0, 2).map((d) => `押金 ${yuan(d.amount)}${HAND[d.at] ?? ''}`),
      // 業者交來代收的租金：收租那天就算進收入了，數字不動，要說為什麼不動，否則像沒記到
      money ? `收入扣掉支出從 ${yuan(m.left)}變成 ${yuan(n.left)}` : before.cases.some((c: Case) => c.type === 'mandate' && (c.delivered?.length ?? 0) !== (now.cases.find((x: Case) => x.id === c.id)?.delivered?.length ?? 0)) && '收入扣掉支出不變，業者代收的時候就算進去了',
    ].filter((x): x is string => !!x),
  };
}
