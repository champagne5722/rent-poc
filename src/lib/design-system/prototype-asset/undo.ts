// 剛記下的那一筆，怎麼改回來。只用規則裡本來就有的修正動作（undeliver、unuse、voidEntry……），不新增規則；規則沒有修正的（例如買方同意承接），這裡就不給。
// 記完之後哪些地方變了，也在這裡比：拿記之前和記之後的狀態各算一次，不另外猜。
import { R, act, book, cj, type Case, type Deposit, type Entry, type State } from './store';
import { infos } from './unit-acts';
import { yuan } from './ui';

/* eslint-disable @typescript-eslint/no-explicit-any */
type Action = { type: string } & Record<string, any>;
const added = <T extends { id: string }>(before: T[], now: T[]) => now.filter((x) => !before.some((y) => y.id === x.id));

/** 一個動作對到哪個修正；修正本身也能改回來，就是照原本的日期再記一次。回傳 null 是規則沒有這種修正。 */
function one(before: State, now: State, a: Action): Action[] | null {
  const entry = (what: (e: Entry) => boolean) => {
    const list = added<Entry>(before.entries, now.entries).filter(what);
    return list.length === 1 ? [{ type: 'voidEntry', id: list[0].id }] : null;
  };
  const was = before.cases.find((c: Case) => c.id === a.id);
  switch (a.type) {
    case 'deliver':
      return [{ type: 'undeliver', id: a.id }];
    case 'use': {
      const reg = added<any>(before.regs, now.regs).find((r) => r.units.includes(a.unit));
      return reg ? [{ type: 'unuse', id: reg.id }] : null;
    }
    case 'rent':
      return entry((e) => !!e.in && !!e.period);
    case 'split':
      return entry((e) => e.what === 'split');
    case 'creditToBuyer':
      return entry((e) => !!e.toBuyer);
    case 'endMandate':
      return was?.lastDay ? [{ type: 'endMandate', id: a.id, lastDay: was.lastDay }] : [{ type: 'unendMandate', id: a.id }];
    // 以前已經通知過別人的，整個拿掉會連以前的一起拿掉
    case 'notify':
      return before.notified ? null : [{ type: 'unnotify' }];
    case 'clearMortgage':
      return [{ type: 'unclear' }];
    case 'sell':
      return [{ type: 'unsell' }];
    case 'transfer':
      return [{ type: 'untransfer' }];
    case 'depositToBuyer':
      return [{ type: 'unBuyer', dep: a.dep }];
    case 'depositBack':
      return [{ type: 'toAgent', dep: a.dep }];
    case 'unBuyer': {
      const e = before.entries.filter((x: Entry) => x.dep === a.dep && x.move === 'buyer').at(-1);
      return e ? [{ type: 'depositToBuyer', dep: a.dep, date: e.date, how: e.how }] : null;
    }
    case 'unendMandate':
      return was?.lastDay ? [{ type: 'endMandate', id: a.id, lastDay: was.lastDay }] : null;
    case 'undeliver': {
      const last = was?.delivered?.at(-1);
      return last ? [{ type: 'deliver', id: a.id, date: last.on }] : null;
    }
    case 'back':
      return [{ type: 'unback', id: a.id, key: a.key }];
    case 'refuse':
      return [{ type: 'unrefuse', id: a.id }];
    case 'putDoc': {
      const doc = added<any>(before.docs, now.docs)[0];
      return doc ? [{ type: 'dropDoc', id: doc.id }] : null;
    }
    default:
      return null;
  }
}
/** 剛才那幾個動作的修正，倒著做。任何一個沒有、或規則現在不准，就回 null（畫面不放「改回來」）。 */
export function reverseOf(before: State, now: State, actions: readonly object[]): Action[] | null {
  const list: Action[] = [];
  for (const a of [...actions].reverse()) {
    const back = one(before, now, a as Action);
    if (!back) return null;
    list.push(...back);
  }
  let state = now;
  for (const a of list) {
    const r = act(state, a);
    if (r.blocked) return null;
    state = r.state;
  }
  return list.length ? list : null;
}
/**
 * 這幾種修正拿掉的東西（通知的日期、整份登記、買賣與過戶紀錄），規則不能照原本的日期再記一次。
 * 剛修正完、還沒做別的事以前，直接放回修正以前的樣子；經過不刪，另外加一句。
 */
const WHOLE = ['unuse', 'unnotify', 'unclear', 'unsell', 'untransfer'];
export function restoreOf(before: State, now: State, actions: readonly object[]): State | null {
  if (!actions.length || !actions.every((a) => WHOLE.includes((a as Action).type))) return null;
  const state = JSON.parse(JSON.stringify(before));
  state.seq = Math.max(before.seq, now.seq);
  for (const c of state.cases as Case[]) {
    const log = now.cases.find((x: Case) => x.id === c.id)?.log;
    if (log && log.length > (c.log?.length ?? 0)) c.log = [...log, { on: now.today, text: '修正：剛才的修正不算，照原本的紀錄' }];
  }
  return state;
}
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
