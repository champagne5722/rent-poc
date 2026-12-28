// 狀態與快轉。規則一律問 owner-rules 與 AssetRules，這裡只決定按鈕對到哪些動作。
import { CHANGE, FAIL, R, RESULT, agentEntries, changesFor, feeIn, isHand, objected, waitOf, NO_END, act, addDays, addMonths, agentOf, caseOf, cj, daysBetween, goingOf, label, mandateEnd, mandateStep, nextDue, pending, periodsOf, renewalOf, stepOf, type AskKind, type Case, type Confirm, type Entry, type State } from './owner-rules';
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
  /** 剛才記了什麼：記之前的樣子與做了哪幾個動作。用來寫「哪裡變了」和「改回來」。換頁、快轉之後就沒有。 */
  last?: { before: State; actions: readonly object[]; n: number; undone?: boolean } | null;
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
  return { ...now, state, forms: next.forms, others: now.others.map((o, k) => (k === i ? { state: now.state, forms: now.forms } : o)), notice: '', rewind: null, last: null };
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
  return { store: { ...store, state, notice: cj(notice), rewind: null, last: null }, blocked: '' };
}
export const newId = (s: State) => `c${s.seq + 1}`;

/* ---------- 快轉：等別人或等日子，屋主自己做不到的事 ---------- */
export interface Skip {
  label: string;
  go: (store: Store) => Store;
  /** 中間有自己收的收租日時才有：跳過去，但不代記收租。 */
  bare?: (store: Store) => Store;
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
const passes = (s: State, day: string) => s.cases.some((c: Case) => c.type === 'lease' && c.movedIn && !c.movedOut && !c.closedOn && !agentOf(s, c) && periodsOf(s, c).some((p) => p.due > s.today && p.due < day && p.left && !pending(s, c, p))) ? '（中間的租金當作都收到）' : '';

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
export const courtSkips = (s: State): Skip[] => (s.court?.stage === 'review' ? [jump('快轉到法院文件核對通過', [{ type: 'courtOk' }], () => '法院文件核對過了，可以繼續簽約。')] : []);
export const consentSkips = (c: Case): Skip[] => [jump('快轉到同意書核對通過', [{ type: 'consentOk', id: c.id }]), jump('同意書被退回', [{ type: 'consentBack', id: c.id }])];
/** 沒有真的承租人：等確認的時候，用快轉看每一種回覆。 */
const SAID: Record<AskKind, string> = { in: '浴室的水龍頭本來就會漏水，紀錄上沒有寫', out: '牆上的洞入住前就有，不是我弄的', rescind: '已經退掉原本的住處，沒有別的地方住', stay: '已經租好別的地方了', sign: '這不是我的簽名' };
export function askSkips(s: State, c: Case, x: Confirm): Skip[] {
  const id = c.id;
  const verb = isHand(x) || x.kind === 'sign' ? '確認' : '同意';
  if (x.by && !x.sent) return [jump(`快轉到${x.by}記下當面確認`, [{ type: 'confirm', id, how: 'onsite', by: x.by }])];
  if (x.by && s.today > x.until) return [jump(`快轉到${x.by}重寄`, [{ type: 'resend', id, email: c.email }])];
  if (!x.sent || s.today > x.until) return [];
  const over = addDays(x.until, 1);
  return [
    jump(`快轉到承租人${verb}`, [{ type: 'opened', id }, { type: 'confirm', id, how: 'link' }]),
    ...(x.by && objected(x) ? [jump(`${x.by}更正後重寄`, [{ type: 'handSend', id, kind: x.kind, date: x.day, by: x.by, again: true }])] : []),
    ...(objected(x) ? [] : [jump(x.kind === 'sign' ? '對方說不是自己簽的' : '承租人不同意，寫了原因', [{ type: 'opened', id }, { type: 'object', id, text: SAID[x.kind] }])]),
    ...(x.opened ? [] : [jump('承租人打開了，還沒回覆', [{ type: 'opened', id }])]),
    jump(`${x.until} 以前都沒有回覆${passes(s, over)}`, [to(over)]),
  ];
}
/** 等對方或等日子時的快轉。第一個是按鈕，其他收在「換一種結果」。 */
export function leaseSkips(s: State, c: Case): Skip[] {
  const agent = agentOf(s, c);
  const step = stepOf(s, c);
  const x = waitOf(c);
  if (x) return askSkips(s, c, x);
  const byAgent = (kind: 'in' | 'out', day: string): Skip[] => {
    const before = day > s.today ? [to(day)] : [];
    const send = { type: 'handSend', id: c.id, kind, date: day, by: agent!.who };
    const word = kind === 'in' ? '入住' : '搬走';
    return [jump(`快轉到${agent!.who}辦好${word}`, [...before, send, { type: 'confirm', id: c.id, how: c.email ? 'link' : 'onsite', by: agent!.who }]), jump(`${agent!.who}送出點交，等承租人確認`, [...before, send])];
  };
  if (step === 'signing') return c.byPaper ? [] : [jump('快轉到對方簽好名', [to(addDays(s.today, 2)), { type: c.renewOf ? 'renewSigned' : 'signed', id: c.id }])];
  if (step === 'waiting') return [jump(`快轉到 ${c.from}${passes(s, c.from)}`, [to(c.from)])];
  if (step === 'handover' && agent) return byAgent('in', s.today);
  if (step !== 'living') return [];
  const day = c.leaveDate ?? (s.today > c.to ? s.today : null);
  if (day && agent) return byAgent('out', day > s.today ? day : s.today);
  if (c.leaveDate && c.leaveDate > s.today) return [jump(`快轉到 ${c.leaveDate}${passes(s, c.leaveDate)}`, [to(c.leaveDate)])];
  return [];
}
/** 代管費由業者自己記，不由系統扣。原型用快轉代替業者。 */
export function feeSkips(s: State, m: Case): Skip[] {
  if (mandateStep(s, m) !== 'running') return [];
  const month = s.today.slice(0, 7);
  const got = agentEntries(s, m).some((e: Entry) => e.feeOf && !e.settledOn);
  return [...(feeIn(s, m, month) ? [] : [jump(`快轉到${m.who}記下 ${month} 代管費`, [{ type: 'agentFee', id: m.id }])]), ...(got ? [jump(`${m.who}更正，拿掉最近一筆代管費`, [{ type: 'agentFix', id: m.id }])] : [])];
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
    else if (!renewalOf(s, c) && c.to !== NO_END) {
      if (!goingOf(s, c.units[0])) add(addDays(c.to, -90), `${where}租約剩 90 天`);
      if (!goingOf(s, c.units[0])) add(addDays(c.to, -60), `${where}租約剩 60 天`);
      add(c.to, `${where}租約最後一天`);
      add(addDays(c.to, 1), `${where}租期滿了，${c.who}還住著`);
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
  return [...days].slice(0, 9).map(([day, texts]) => ({ ...jump(day, [to(day)]), ...(passes(s, day) ? { bare: jump(day, [{ type: 'goto', to: day, auto: false }]).go } : {}), label: `${day}　${texts.join('、')}` }));
}
export const daysTo = (s: State, day: string) => daysBetween(s.today, day);
export const amount = (text: string) => Number((text ?? '').replace(/[,，\s元]/g, '') || NaN);
export const caseById = caseOf;
