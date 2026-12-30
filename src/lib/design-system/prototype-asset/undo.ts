// 剛記下的那一筆怎麼改回來：回到記之前的整份樣子，帳、款項、保管人、文件一起回去。
// 記完之後哪些地方變了，也在這裡比：拿記之前和記之後的狀態各算一次，不另外猜。
import { UNDOABLE } from './history';
import { R, book, cj, type Case, type Deposit, type State } from './store';
import { infos } from './unit-acts';
import { yuan } from './ui';

/** 剛才那幾個動作改回來之後的樣子；有任何一個不給改回來就回 null（畫面不放「改回來」）。 */
export const undoLast = (before: State, actions: readonly object[]): State | null => (actions.length && actions.every((a) => UNDOABLE.has((a as { type: string }).type)) ? before : null);
/** 日期、賣價、證明都要重填的那兩種：改回來以前先問一次。其他的就在剛記完的那一行，按了直接改回來。 */
export const HEAVY = ['sell', 'transfer'];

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
