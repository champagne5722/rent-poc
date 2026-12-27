// 狀態與動作。規則一律問 AssetRules（上一份原型的 rules 段落），這裡只決定按鈕對到哪一個動作、怎麼退回上一步。
import { AssetRules as R, Demo } from 'virtual:rules';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type State = any;
export type Lease = any;
export { R };

export const UNIT = 'u2';
const LEASE = 'N2';

export interface Terms {
  who: string;
  /** 租約寄到哪裡。規則沒有這一項，只記在表單內容裡。 */
  email: string;
  from: string;
  to: string;
  rent: string;
  deposit: string;
}
export const NO_TERMS: Terms = { who: '', email: '', from: '', to: '', rent: '', deposit: '' };

/** 做過的每一步。demo 是「快轉」：對方或時間做的事，不是屋主做的。 */
interface Past {
  state: State;
  demo?: string;
  /** 只有「重來」會清掉表單，所以只有它要記住清掉之前的內容。 */
  terms?: Terms;
}
export interface Store {
  state: State;
  past: readonly Past[];
  /** 填過的租約內容：退回修改時不用重填。 */
  terms: Terms;
}

const must = (state: State, action: object): State => {
  const r = R.apply(state, action);
  if (r.blocked) throw new Error(r.blocked);
  return r.state;
};

/** 起點：上一份原型的同一批假資料，弟弟 1 月底搬走後的第一天。 */
export function initial(): Store {
  let s = Demo.SEEDS.base();
  s = must(s, { type: 'advance', to: '2027-01-31' });
  s = must(s, { type: 'register', kind: 'empty', units: [UNIT], from: '2027-02-01' });
  s = must(s, { type: 'advance', to: '2027-02-01' });
  return { state: s, past: [], terms: NO_TERMS };
}

export const leaseOf = (s: State): Lease | undefined => s.cases.find((c: Lease) => c.id === LEASE);
export const depositOf = (s: State, c: Lease) => R.deposits(s).find((d: any) => d.caseId === c.id);
/** 還在手上的押金。單位表與現金帳都用這一份，兩邊才不會不同。 */
export const heldDeposits = (s: State) => R.deposits(s).filter((d: any) => d.held);
/** 哪一天收到這筆押金。 */
export const receivedOn = (s: State, d: any): string => s.entries.find((e: any) => e.dep === d.id && !e.move).date;

export type Step = 'vacant' | 'finding' | 'draft' | 'signing' | 'deposit' | 'waiting' | 'handover' | 'done';
/** 2 樓走到哪一步。由規則的紀錄算出，不另外存。 */
export function stepOf(s: State): Step {
  const c = leaseOf(s);
  if (!c) return 'vacant';
  if (c.stage === 'recruit') return 'finding';
  if (c.stage === 'draft') return 'draft';
  if (c.stage === 'signing') return 'signing';
  if (c.movedIn) return 'done';
  if (R.nextFor(s, c).includes('collect')) return 'deposit';
  return s.today < c.from ? 'waiting' : 'handover';
}

const step = (store: Store, state: State, demo?: string): Store => ({ ...store, state, past: [...store.past, { state: store.state, demo }] });
type Result = { store: Store; blocked: string };
const run = (store: Store, actions: object[], demo?: string): Result => {
  let s = store.state;
  for (const a of actions) {
    const r = R.apply(s, a);
    if (r.blocked) return { store, blocked: r.blocked };
    s = r.state;
  }
  return { store: step(store, s, demo), blocked: '' };
};

export const startFinding = (store: Store) => run(store, [{ type: 'arrange', kind: 'lease', units: [UNIT], id: LEASE }]);

export const amount = (text: string) => Number(text.replace(/[,，\s元]/g, '') || NaN);
export const saveTerms = (store: Store, terms: Terms) => {
  const r = run(store, [
    { type: 'agree', id: LEASE, who: terms.who },
    { type: 'fillTerms', id: LEASE, from: terms.from, to: terms.to, rent: amount(terms.rent), deposit: amount(terms.deposit) },
  ]);
  return { ...r, store: { ...r.store, terms } };
};
export const send = (store: Store) => run(store, [{ type: 'sendSign', id: LEASE }]);
export const collect = (store: Store, date: string) => run(store, [{ type: 'addEntry', date, cat: '押金', dir: 'in', amount: leaseOf(store.state).deposit, units: [UNIT], caseId: LEASE, item: '2 樓押金' }]);
export const moveIn = (store: Store) => run(store, [{ type: 'handIn', id: LEASE }]);

/** 快轉：屋主自己做不到的事。沒有要等的就是 null。 */
export function fastForward(store: Store): { label: string; go: () => Store } | null {
  const s = store.state;
  const c = leaseOf(s);
  switch (stepOf(s)) {
    case 'signing': {
      const twoDays = R.addDays(s.today, 2);
      return { label: '快轉到對方簽好名', go: () => run(store, [{ type: 'advance', to: twoDays }, { type: 'signed', id: LEASE }], '倒回簽好之前').store };
    }
    case 'waiting':
      return { label: `快轉到 ${c.from}`, go: () => run(store, [{ type: 'advance', to: c.from }], '倒回快轉之前').store };
    default:
      return null;
  }
}

export const lastDemo = (store: Store) => store.past.at(-1)?.demo;
/** 上一步是屋主自己做的，才能從產品畫面退回。 */
export const canStepBack = (store: Store) => store.past.length > 0 && !lastDemo(store);
export const back = (store: Store): Store => {
  const last = store.past.at(-1)!;
  return { state: last.state, past: store.past.slice(0, -1), terms: last.terms ?? store.terms };
};
export const canRestart = (store: Store) => store.past.length > 0 || Object.values(store.terms).some(Boolean);
export const restart = (store: Store): Store => ({ ...initial(), past: [...store.past, { state: store.state, demo: '取消重來', terms: store.terms }] });
