// 狀態與快轉。規則一律問 owner-rules 與 AssetRules，這裡只決定按鈕對到哪些動作。
import { CHANGE, FAIL, R, RESULT, changesFor, NO_END, act, addDays, addMonths, agentOf, caseOf, cj, daysBetween, goingOf, label, mandateEnd, mandateStep, nextDue, periodsOf, renewalOf, stepOf, type Case, type State } from './owner-rules';
import { START_LABEL, empty, seed, type StartKey } from './seeds';

/* eslint-disable @typescript-eslint/no-explicit-any */
export * from './owner-rules';
export { START_LABEL, type StartKey };

export type Values = Record<string, string>;
export interface Store {
  state: State;
  /** 填到一半的表單：離開再回來、退回修改時不用重填。 */
  forms: Record<string, Values>;
  /** 其他不動產：賣掉之後再登錄下一棟時，原本那一棟放在這裡。 */
  others: { state: State; forms: Record<string, Values> }[];
  /** 剛做完的事，在頁面上方寫一行。 */
  notice: string;
  /** 原型的「倒回」：快轉或跳起點之前的樣子。做了別的事就沒有了。 */
  rewind: { label: string; store: Store; path: string } | null;
}
export const initial = (key: StartKey = 'begin'): Store => ({ state: seed(key), forms: {}, others: [], notice: '', rewind: null });
/** 登錄下一棟：現在這一棟收到旁邊，從空白開始，今天是同一天。 */
export const another = (now: Store): Store => ({ state: empty(now.state.today), forms: {}, others: [...now.others, { state: now.state, forms: now.forms }], notice: '', rewind: null });
/** 換看另一棟。兩棟的今天是同一天。 */
export function switchTo(now: Store, i: number): Store {
  const next = now.others[i];
  if (!next) return now;
  const state = next.state.today < now.state.today ? act(next.state, { type: 'goto', to: now.state.today }).state : next.state;
  return { ...now, state, forms: next.forms, others: now.others.map((o, k) => (k === i ? { state: now.state, forms: now.forms } : o)), notice: '', rewind: null };
}

export type Result = { store: Store; blocked: string };
/** 依序做幾個動作，任何一個被擋下就全部不算。 */
export function run(store: Store, actions: object[], notice = ''): Result {
  let state = store.state;
  for (const a of actions) {
    const r = act(state, a);
    if (r.blocked) return { store, blocked: r.blocked };
    state = r.state;
  }
  return { store: { ...store, state, notice: cj(notice), rewind: null }, blocked: '' };
}
export const newId = (s: State) => `c${s.seq + 1}`;

/* ---------- 快轉：等別人或等日子，屋主自己做不到的事 ---------- */
export interface Skip {
  label: string;
  go: (store: Store) => Store;
}
const jump = (text: string, actions: object[], notice?: (s: State) => string): Skip => ({
  label: cj(text),
  go: (store) => {
    const r = run(store, actions);
    if (r.blocked) return { ...store, notice: r.blocked };
    return { ...r.store, notice: notice ? cj(notice(r.store.state)) : '', rewind: { label: '倒回快轉之前', store, path: window.location.hash.slice(1) } };
  },
});
const to = (day: string) => ({ type: 'goto', to: day, auto: true });
/** 中間經過自己收的收租日時，在按鈕上寫明原型怎麼處理。 */
const passes = (s: State, day: string) => s.cases.some((c: Case) => c.type === 'lease' && c.movedIn && !c.movedOut && !c.closedOn && !agentOf(s, c) && periodsOf(s, c).some((p) => p.due > s.today && p.due < day && p.left)) ? '（中間的租金當作都收到）' : '';

type KeyOf<T> = Extract<keyof T, string>;
const keys = <T extends object>(x: T) => Object.keys(x) as KeyOf<T>[];
/** 核對的每一種結果。第一個是最單純的：單獨持有，沒有抵押。 */
export function reviewSkips(s: State): Skip[] {
  const day = to(addDays(s.today, 1));
  return [
    ...keys(RESULT).map((k) => jump(k === 'plain' ? '快轉到核對完成' : `通過：${RESULT[k]}`, [day, { type: 'approve', result: k }], (now) => `核對通過了。謄本上${RESULT[k].split('，')[0].replace('你單獨所有', '是你單獨所有').replace(/^(兩|三)/, '是$1')}，${R.limits(now)}。`)),
    ...keys(FAIL).map((k) => jump(`沒通過：${FAIL[k].short}`, [day, { type: 'reject', why: k }])),
  ];
}
export function copySkips(s: State): Skip[] {
  const day = to(addDays(s.today, 1));
  return [
    ...changesFor(s).map((k) => jump(k === 'same' ? '快轉到核對完成' : `通過：${CHANGE[k]}`, [day, { type: 'copyPass', change: k }], (now) => `新謄本核對通過了：${CHANGE[k]}。現在${R.limits(now)}。`)),
    ...keys(FAIL).map((k) => jump(`沒通過：${FAIL[k].short}`, [day, { type: 'copyFail', why: k }])),
  ];
}
export const consentSkips = (c: Case): Skip[] => [jump('快轉到同意書核對通過', [{ type: 'consentOk', id: c.id }]), jump('同意書被退回', [{ type: 'consentBack', id: c.id }])];
export function leaseSkip(s: State, c: Case): Skip | null {
  const agent = agentOf(s, c);
  const step = stepOf(s, c);
  if (step === 'signing') return jump('快轉到對方簽好名', [to(addDays(s.today, 2)), { type: c.renewOf ? 'renewSigned' : 'signed', id: c.id }]);
  if (step === 'waiting') return jump(`快轉到 ${c.from}${passes(s, c.from)}`, [to(c.from)]);
  if (step === 'rescinding') return jump('快轉到房客同意', [{ type: 'rescindAgree', id: c.id }]);
  if (step === 'handover' && agent) return jump(`快轉到${agent.who}辦好入住`, [{ type: 'moveIn', id: c.id, by: agent.who }]);
  if (step !== 'living') return null;
  if (c.leaveAsk) return jump('快轉到房客同意', [{ type: 'unleave', id: c.id, agreed: true }]);
  const day = c.leaveDate ?? (s.today > c.to ? s.today : null);
  if (day && agent) return jump(`快轉到${agent.who}辦好搬走`, [...(day > s.today ? [to(day)] : []), { type: 'moveOut', id: c.id, by: agent.who }]);
  if (c.leaveDate && c.leaveDate > s.today) return jump(`快轉到 ${c.leaveDate}${passes(s, c.leaveDate)}`, [to(c.leaveDate)]);
  return null;
}
export function mandateSkip(s: State, m: Case): Skip | null {
  const step = mandateStep(s, m);
  if (step === 'signing') return jump('快轉到業者簽好名', [to(addDays(s.today, 2)), { type: 'signed', id: m.id }]);
  if (step === 'waiting') return jump(`快轉到 ${m.from}${passes(s, m.from)}`, [to(m.from)]);
  return null;
}
export const noticeSkip = (m: Case): Skip => jump(`快轉到${m.who}通知好了`, [{ type: 'back', id: m.id, key: 'notice', by: m.who }]);

/** 最下面橫條的快轉清單：接下來會發生事情的日子。 */
export function dateSkips(s: State): Skip[] {
  if (!s.units.length || s.transfer) return [];
  const list: [string, string][] = [];
  const add = (day: string | undefined, text: string) => day && day > s.today && list.push([day, cj(text)]);
  const dues = s.cases.filter((c: Case) => c.type === 'lease' && stepOf(s, c) === 'living' && !agentOf(s, c)).map((c: Case) => nextDue(s, c)?.due).filter(Boolean).sort();
  add(dues[0], '下一次收租日');
  for (const c of s.cases.filter((x: Case) => x.type === 'lease')) {
    const where = label(s, c.units);
    const step = stepOf(s, c);
    if (step === 'waiting') add(c.from, `${where}${c.renewOf ? '續約' : '新租約'}開始`);
    if (step !== 'living') continue;
    if (c.leaveDate) add(c.leaveDate, `${where}${c.who}要搬走`);
    else if (!renewalOf(s, c)) {
      if (!goingOf(s, c.units[0])) add(addDays(c.to, -60), `${where}租約剩 60 天`);
      add(c.to, `${where}租約最後一天`);
      add(addDays(c.to, 1), `${where}租期過了，${c.who}還沒搬`);
    }
  }
  for (const m of s.cases.filter((x: Case) => x.type === 'mandate' && x.stage === 'signed')) {
    add(m.from, `${label(s, m.units)}委託開始`);
    add(addDays(mandateEnd(m), 1), `${label(s, m.units)}委託結束的隔天`);
  }
  for (const r of s.regs.filter((x: any) => x.kind === 'lend' && !x.replaced && !x.leftOn && x.to !== NO_END)) add(addDays(r.to, 1), `${label(s, r.units)}${r.who}過了期限還沒還`);
  add(addMonths(s.today, 1), '過一個月');
  const days = new Map<string, string[]>();
  for (const [day, text] of list.sort((a, b) => (a[0] < b[0] ? -1 : 1))) days.set(day, [...(days.get(day) ?? []), text]);
  return [...days].slice(0, 9).map(([day, texts]) => ({ ...jump(day, [to(day)]), label: `${day}　${texts.join('、')}` }));
}
export const daysTo = (s: State, day: string) => daysBetween(s.today, day);
export const amount = (text: string) => Number((text ?? '').replace(/[,，\s元]/g, '') || NaN);
export const caseById = caseOf;
