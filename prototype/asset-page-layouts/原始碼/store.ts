// 狀態與動作。規則一律問 AssetRules，這裡只決定按鈕對到哪些動作、怎麼退回上一步。
// 和上一份的差別：同時可以有好幾件出租在辦，所以每個動作都帶著是哪一件，不寫死某一層。
import { AssetRules as R } from 'virtual:rules';
import { seed } from './seeds';

/* eslint-disable @typescript-eslint/no-explicit-any */
export type State = any;
export type Lease = any;
export { R };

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

export interface Store {
  state: State;
  /** 每一件出租填過的租約內容：退回修改時不用重填。 */
  terms: Record<string, Terms>;
  /** 每一件出租入住前，那幾個單位「誰在用」的紀錄：取消入住時還原。 */
  before: Record<string, any[]>;
  /** 原型的「倒回」：快轉與重來之前的樣子。做了別的事就沒有了。 */
  rewind: { label: string; store: Store } | null;
  /** 剛做完的事，在資產頁寫一行。 */
  notice: string;
}
export const initial = (): Store => ({ state: seed(), terms: {}, before: {}, rewind: null, notice: '' });

type Result = { store: Store; blocked: string };
function run(store: Store, actions: object[], more: Partial<Store> = {}): Result {
  let s = store.state;
  for (const a of actions) {
    const r = R.apply(s, a);
    if (r.blocked) return { store, blocked: r.blocked };
    s = r.state;
  }
  return { store: { ...store, state: s, rewind: null, notice: '', ...more }, blocked: '' };
}

/** 數字和中文之間補一個空格：單位的名稱可能是「2 樓」「203」或「整間」，接在句子裡才不會黏住。 */
export const cj = (text: string) => text.replace(/([\u4e00-\u9fff])(\d)/g, '$1 $2').replace(/(\d)([\u4e00-\u9fff])/g, '$1 $2');

export const label = (s: State, units: string[]): string => (units.length === s.units.length && units.length > 1 ? '整棟' : s.units.filter((u: any) => units.includes(u.id)).map((u: any) => u.name).join('、'));
export const caseName = (s: State, c: any): string => cj(label(s, c.units) + ({ lease: '出租', mandate: '委託管理', sale: '出售' } as any)[c.type]);

export const caseOf = (s: State, id: string): Lease | undefined => s.cases.find((c: Lease) => c.id === id && c.type === 'lease');
/** 這個單位正在辦、房客還沒入住的出租。 */
export const goingOf = (s: State, u: string): Lease | undefined => s.cases.find((c: Lease) => c.type === 'lease' && !c.movedIn && c.units.includes(u));
export const depositOf = (s: State, c: Lease) => R.deposits(s).find((d: any) => d.caseId === c.id);
/** 還在手上的押金。各處都用這一份，數字才不會不同。 */
export const heldDeposits = (s: State) => R.deposits(s).filter((d: any) => d.held);
export const receivedOn = (s: State, d: any): string => s.entries.find((e: any) => e.dep === d.id && !e.move).date;

export type Step = 'finding' | 'draft' | 'signing' | 'deposit' | 'waiting' | 'handover' | 'done';
/** 一件出租走到哪一步。由規則的紀錄算出，不另外存。 */
export function stepOf(s: State, c: Lease): Step {
  if (c.stage === 'recruit') return 'finding';
  if (c.stage === 'draft') return 'draft';
  if (c.stage === 'signing') return 'signing';
  if (c.movedIn) return 'done';
  if (R.nextFor(s, c).includes('collect')) return 'deposit';
  return s.today < c.from ? 'waiting' : 'handover';
}
/** 輪到屋主做的步驟；其他是等對方或等日子。 */
export const MY_TURN: readonly Step[] = ['finding', 'draft', 'deposit', 'handover'];

export function startRent(store: Store, units: string[]): { store: Store; id: string } {
  const next = run(store, [{ type: 'arrange', kind: 'lease', units }]).store;
  return { store: next, id: next.state.cases.at(-1).id };
}
/** 登記自己住，或沒有人用，從今天起。一個單位一筆，之後才好各自改。 */
export function register(store: Store, kind: 'self' | 'empty', units: string[]): Store {
  const s = store.state;
  const notice = cj(kind === 'self' ? `${label(s, units)}從 ${s.today} 起改成你自己住。` : `${label(s, units)}從 ${s.today} 起沒有人用。原本自己住的紀錄還在「正在辦的事」裡。`);
  const r = run(store, units.map((u) => ({ type: 'register', kind, units: [u], from: s.today })), { notice });
  if (r.blocked) throw new Error(r.blocked);
  return r.store;
}

export const amount = (text: string) => Number(text.replace(/[,，\s元]/g, '') || NaN);
export const termsOf = (store: Store, id: string) => store.terms[id] ?? NO_TERMS;
export const setTerms = (store: Store, id: string, terms: Terms): Store => ({ ...store, terms: { ...store.terms, [id]: terms } });
export const saveTerms = (store: Store, id: string, t: Terms) =>
  run(setTerms(store, id, t), [
    { type: 'agree', id, who: t.who },
    { type: 'fillTerms', id, from: t.from, to: t.to, rent: amount(t.rent), deposit: amount(t.deposit) },
  ]);
export const send = (store: Store, id: string) => run(store, [{ type: 'sendSign', id }]).store;
export function collect(store: Store, id: string, date: string) {
  const c = caseOf(store.state, id);
  return run(store, [{ type: 'addEntry', date, cat: '押金', dir: 'in', amount: c.deposit, units: c.units, caseId: id, item: cj(`${label(store.state, c.units)}押金`) }]);
}
export function moveIn(store: Store, id: string): Store {
  const s = store.state;
  const c = caseOf(s, id);
  const regs = s.regs.filter((r: any) => r.units.some((u: string) => c.units.includes(u)));
  const r = run(store, [{ type: 'handIn', id }], { before: { ...store.before, [id]: regs }, notice: cj(`${label(s, c.units)}已經租給${c.who}，租到 ${c.to}。`) });
  if (r.blocked) throw new Error(r.blocked);
  return r.store;
}

/** 能不能退回：起始資料裡早就住進去的租約、對方已經簽好的約，不能從這裡退。 */
export const canStepBack = (store: Store, c: Lease): boolean => {
  const step = stepOf(store.state, c);
  if (step === 'done') return !!store.before[c.id];
  return step === 'finding' || (step === 'draft' && !!store.terms[c.id]) || step === 'signing' || !!depositOf(store.state, c);
};
/** 退回這一件的上一步，只動這一件，不影響其他層。原型直接還原，正式系統應留更正紀錄。 */
export function stepBack(store: Store, id: string): Store {
  const s = JSON.parse(JSON.stringify(store.state));
  const c = caseOf(s, id);
  const terms = { ...store.terms };
  switch (stepOf(s, c)) {
    case 'done':
      c.movedIn = null;
      s.docs = s.docs.filter((d: any) => !(d.onId === id && d.name.endsWith('點交紀錄')));
      s.regs = [...s.regs.filter((r: any) => !r.units.some((u: string) => c.units.includes(u))), ...store.before[id]];
      break;
    case 'finding':
      s.cases = s.cases.filter((x: any) => x !== c);
      delete terms[id];
      break;
    case 'draft':
      Object.assign(c, { stage: 'recruit', who: '', from: undefined, to: undefined });
      break;
    case 'signing':
      c.stage = 'draft';
      break;
    default:
      s.entries = s.entries.filter((e: any) => !(e.dep && e.caseId === id));
  }
  return { ...store, state: s, terms, rewind: null, notice: '' };
}

/** 快轉：對方簽名、日子到了，屋主自己做不到的事。快轉經過別人的租約到期日時，當作那位房客準時搬走，押金也退了，並寫在按鈕上。 */
export function fastForward(store: Store, c: Lease): { label: string; go: () => Store } | null {
  const s = store.state;
  const step = stepOf(s, c);
  if (step !== 'signing' && step !== 'waiting') return null;
  const target = step === 'signing' ? R.addDays(s.today, 2) : c.from;
  const leaving = s.cases.filter((x: Lease) => x.type === 'lease' && x.movedIn && !x.movedOut && x.to < target).sort((a: Lease, b: Lease) => (a.to < b.to ? -1 : 1));
  const actions = [...leaving.flatMap((x: Lease) => [{ type: 'advance', to: x.to }, { type: 'handOut', id: x.id }, { type: 'close', id: x.id }]), { type: 'advance', to: target }, ...(step === 'signing' ? [{ type: 'signed', id: c.id }] : [])];
  const also = leaving.length ? `（${leaving.map((x: Lease) => cj(`${label(s, x.units)}${x.who}`)).join('、')}到期搬走）` : '';
  return { label: (step === 'signing' ? '快轉到對方簽好名' : `快轉到 ${target}`) + also, go: () => run(store, actions, { rewind: { label: '倒回快轉之前', store } }).store };
}
export const restart = (store: Store): Store => ({ ...initial(), rewind: { label: '取消重來', store } });
