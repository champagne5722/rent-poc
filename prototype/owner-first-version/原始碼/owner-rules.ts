// 屋主流程的規則。現況（誰在用、誰在管、押金在哪、剩多少）一律問 asset-lifecycle 的 AssetRules，不重寫。
// 這裡只補「規格寫了、AssetRules 沒有」的動作，每一段註明出處。純函式：不碰畫面、不讀時鐘。
import { AssetRules as R } from 'virtual:rules';
import { HOLD, consentGap, consentsOf, mineOf, nextTitle, others, pendingConsent, rowKey, seizureOf, shareText, titleNo, titleOf, type Consent, type Owner, type Title } from './title-rules';

/* R.useOf 這些是規則函式，不是 React Hook */
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks */
export { R };
export * from './title-rules';
export type State = any;
export type Case = any;
export type Entry = any;

export const addDays: (d: string, n: number) => string = R.addDays;
export const daysBetween = (a: string, b: string) => Math.round((Date.parse(b) - Date.parse(a)) / 864e5);
const monthDays = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();
/** 加幾個月。那個月沒有這一天時取月底。 */
export function addMonths(d: string, n: number): string {
  const [y, m, day] = d.split('-').map(Number);
  const at = y * 12 + (m - 1) + n;
  const yy = Math.floor(at / 12);
  const mm = (at % 12) + 1;
  return `${yy}-${String(mm).padStart(2, '0')}-${String(Math.min(day, monthDays(yy, mm))).padStart(2, '0')}`;
}
const min = (a: string, b: string) => (a < b ? a : b);

/** 「元」和前面的數字不分開換行。 */
const NB = '\u00a0';
/** 數字和中文之間補一個空格：單位的名稱可能是「2 樓」「203」或「整間」。 */
export const cj = (text: string) => text.replace(/(\d) 元/g, `$1${NB}元`).replace(/([\u4e00-\u9fff])(\d)/g, '$1 $2').replace(/(\d)([\u4e00-\u9fff])/g, '$1 $2');
export const label = (s: State, units: string[]): string => (units.length === s.units.length && units.length > 1 ? '整棟' : s.units.filter((u: any) => units.includes(u.id)).map((u: any) => u.name).join('、'));
export const caseOf = (s: State, id: string): Case | undefined => s.cases.find((c: Case) => c.id === id);
export const saleOf = (s: State): Case | undefined => s.cases.find((c: Case) => c.type === 'sale');
export const caseName = (s: State, c: Case): string => cj(label(s, c.units) + (c.type === 'lease' ? (c.renewOf ? '續約' : '出租') : c.type === 'mandate' ? '委託代管' : '出售'));
const share = (a: string[], b: string[]) => a.some((x) => b.includes(x));

/* ---------- 委託代管中，誰做事 ---------- */
export const mandateNow = (s: State, u: string): Case | undefined => {
  const id = R.manageOf(s, u).caseId;
  return id && caseOf(s, id);
};
/** 這份租約現在由哪一家業者經手。沒有就是屋主自己。委託範圍固定是收租、修繕、點交，範圍外的（簽約、續約、押金）仍由屋主做（#1584「誰能做什麼」）。 */
export const agentOf = (s: State, c: Case): Case | undefined => mandateNow(s, c.units[0]);

/* ---------- 每月租金：到期未收才列「要收」，不進合計（#1587） ---------- */
export interface Period {
  key: string;
  from: string;
  to: string;
  due: string;
  amount: number;
  paid: number;
  left: number;
}
const live = (s: State, e: Entry) => !R.voided(s, e);
export function periodsOf(s: State, c: Case): Period[] {
  const out: Period[] = [];
  if (!c.from || c.stage !== 'signed') return out;
  const cut = (from: string, end: string, tag: string) => {
    for (let i = 0; ; i++) {
      const a = addMonths(from, i);
      if (a > end) return;
      const full = addDays(addMonths(from, i + 1), -1);
      const to = min(full, end);
      if (c.recordFrom && a < c.recordFrom) continue;
      const [y, m] = a.split('-').map(Number);
      // 不足一個月依日數比例（ADR-0050 決議 5）
      const amount = to === full ? c.rent : Math.round((c.rent * (daysBetween(a, to) + 1)) / monthDays(y, m));
      const key = tag + a;
      const paid = s.entries.filter((e: Entry) => e.caseId === c.id && e.period === key && live(s, e)).reduce((t: number, e: Entry) => t + e.in, 0);
      out.push({ key, from: a, to, due: a, amount, paid, left: amount - paid });
    }
  };
  cut(c.from, c.movedOut ? min(c.movedOut, c.to) : c.to, '');
  // 到期後才補簽續約：中間那段照舊約的租金補上應收（#1553）
  if (c.gap) cut(c.gap.from, c.gap.to, 'gap-');
  return out;
}
export const dueOf = (s: State, c: Case) => (c.closedOn || !c.movedIn ? [] : dueAll(s, c));
/** 已經到期、還沒收齊的，結清了也算得出來。過戶之後才到期的歸買方，不算在內。 */
export const dueAll = (s: State, c: Case): Period[] => (c.movedIn ? periodsOf(s, c).filter((p) => p.due <= lastDue(s) && p.left > 0) : []);
/** 屋主的應收算到哪一天為止。 */
export const lastDue = (s: State): string => (s.transfer ? min(s.transfer.date, s.today) : s.today);
/** 屋主自己要收的：業者只收委託開始之後到期的，之前欠的仍由屋主收（#1584「誰能做什麼」）。 */
export const mineDue = (s: State, c: Case): Period[] => {
  const m = agentOf(s, c);
  return dueAll(s, c).filter((p) => !m || p.due < m.from);
};
export const nextDue = (s: State, c: Case) => periodsOf(s, c).find((p) => p.due > s.today && p.left > 0);

/* ---------- 押金 ---------- */
export interface Deposit {
  id: string;
  caseId: string;
  units: string[];
  amount: number;
  at: 'agent' | 'seller' | 'buyer' | 'tenant' | 'renewal';
  held: boolean;
  undecided: boolean;
  owedToBuyer: boolean;
  why: string;
}
export const depositsOf = (s: State, c: Case): Deposit[] => R.deposits(s).filter((d: Deposit) => d.caseId === c.id);
const sum = (list: { amount: number }[]) => list.reduce((t, d) => t + d.amount, 0);
const isExcess = (s: State, d: Deposit) => !!s.entries.find((e: Entry) => e.dep === d.id && !e.move)?.excess;
export function depositState(s: State, c: Case) {
  const all = depositsOf(s, c);
  const held = all.filter((d) => d.held);
  const proper = held.filter((d) => !isExcess(s, d));
  // 上一份還欠租時，押金先留在上一份（#1558），還沒轉過來，不是少收
  const before = bundleOf(s, c).filter((x) => x !== c);
  return {
    held: sum(held),
    /** 還留在上一份租約的押金。 */
    before: before.flatMap((x) => depositsOf(s, x)).filter((d) => d.held),
    /** 還差多少沒收。 */
    short: c.closedOn || c.movedOut || c.stage !== 'signed' || (c.movedIn && before.length) ? 0 : Math.max(0, (c.deposit ?? 0) - sum(all.filter((d) => !isExcess(s, d)))),
    /** 續約後押金變少，要退的差額（#1553）。 */
    excess: sum(held.filter((d) => isExcess(s, d))),
    proper: sum(proper),
    atAgent: [...before.flatMap((x) => depositsOf(s, x)).filter((d) => d.held), ...held].filter((d) => d.at === 'agent'),
    list: all,
  };
}
/** 同一份租約、同一個人保管的押金合成一列（續約後補收過差額的會有兩筆）。 */
export function byCase(list: Deposit[]): (Deposit & { ids: string[] })[] {
  const out: (Deposit & { ids: string[] })[] = [];
  for (const d of list) {
    const x = out.find((o) => o.caseId === d.caseId && o.at === d.at);
    if (x) Object.assign(x, { amount: x.amount + d.amount, ids: [...x.ids, d.id] });
    else out.push({ ...d, ids: [d.id] });
  }
  return out;
}
/** 押金在哪一家業者手上：收下它的那一家。後來換了業者，沒交還以前仍在原本那一家。 */
export const keeperOf = (s: State, d: Deposit): Case | undefined => caseOf(s, s.entries.find((e: Entry) => e.dep === d.id && !e.move)?.heldBy);
export const holderName = (s: State, d: Deposit) => (d.at === 'agent' ? (keeperOf(s, d)?.who ?? '代管業者') : d.at === 'seller' ? '你' : d.at === 'buyer' ? '買方' : d.at === 'renewal' ? '轉到續約' : '已退還房客');

/* ---------- 一件出租走到哪一步 ---------- */
export type Step = 'finding' | 'draft' | 'signing' | 'deposit' | 'waiting' | 'blocked' | 'handover' | 'rescinding' | 'refund' | 'living' | 'owing' | 'settle' | 'closed';
/** 這份租約的續約已經開始了：房客照續約住著，上一份只剩欠的租金還沒收。 */
export const startedNext = (s: State, c: Case): Case | undefined => s.cases.find((x: Case) => x.renewOf === c.id && !x.rescindedOn && x.movedIn && x.movedIn <= s.today);
/** 同一位房客現在照哪一份住：一路接到最後一份已經開始的續約。 */
export const currentOf = (s: State, c: Case): Case => {
  const n = startedNext(s, c);
  return n ? currentOf(s, n) : c;
};
/** 還沒結束的上一份，連同這一份。押金和欠租都還在上一份時，搬走要一起結清。 */
export function bundleOf(s: State, c: Case): Case[] {
  if (c.closedOn) return [...(c.settledWith ?? []).map((id: string) => caseOf(s, id)), c];
  const old = oldOf(s, c);
  return c.movedIn && old && !old.closedOn ? [...bundleOf(s, old), c] : [c];
}
/** 房客還住著（或續約住著）、屋主還沒收到的租金。每一頁的待辦都問這裡。搬走之後併在結清那一件。 */
export const rentTodo = (s: State, c: Case): Period[] => (c.type === 'lease' && ['living', 'owing'].includes(stepOf(s, c)) && !currentOf(s, c).movedOut ? mineDue(s, c) : []);
export const renewalOf = (s: State, c: Case): Case | undefined => s.cases.find((x: Case) => x.renewOf === c.id && !x.rescindedOn);
export const oldOf = (s: State, c: Case): Case | undefined => (c.renewOf ? caseOf(s, c.renewOf) : undefined);
export function stepOf(s: State, c: Case): Step {
  if (c.closedOn) return 'closed';
  if (c.rescindedOn) return 'refund';
  if (c.stage === 'recruit') return 'finding';
  if (c.stage === 'draft') return 'draft';
  if (c.stage === 'signing') return 'signing';
  if (c.movedOut) return 'settle';
  if (c.movedIn) return startedNext(s, c) ? 'owing' : 'living';
  if (c.rescind) return 'rescinding';
  if (c.renewOf) return 'waiting';
  if (depositState(s, c).short) return 'deposit';
  if (s.today < c.from) return 'waiting';
  return insideOf(s, c) ? 'blocked' : 'handover';
}
/** 這幾個單位裡面還住著的人（前一位房客、借用的人），沒搬走新房客就不能入住。 */
export function insideOf(s: State, c: Case): { who: string; caseId?: string; unit: string } | undefined {
  for (const u of c.units) {
    const x = R.useOf(s, u);
    if ((x.kind === 'leased' || x.kind === 'overdue') && !caseOf(s, x.caseId).movedOut) return { who: x.who, caseId: x.caseId, unit: u };
    if (x.kind === 'lend' || x.kind === 'lendLate') return { who: x.who, unit: u };
  }
}
/** 輪到屋主做的步驟；其他是等對方或等日子。 */
export const MY_TURN: readonly Step[] = ['finding', 'draft', 'deposit', 'handover', 'blocked', 'refund', 'settle'];
/** 這個單位正在辦、房客還沒入住的出租（續約另外算）。 */
export const goingOf = (s: State, u: string): Case | undefined => s.cases.find((c: Case) => c.type === 'lease' && !c.renewOf && !c.movedIn && !c.closedOn && !c.rescindedOn && c.units.includes(u));

/* ---------- 委託代管：代收的錢、結束後的交還清單（#1584、#1587） ---------- */
export const agentEntries = (s: State, m: Case) => s.entries.filter((e: Entry) => e.mandateId === m.id && live(s, e));
/** 業者代收、還沒交給屋主的錢：租金減掉代管費。 */
export const agentHolds = (s: State, m: Case) => handed(s, agentEntries(s, m).filter((e: Entry) => !e.settledOn));
/** 一次交來的錢包含哪幾期租金、扣了哪幾個月的代管費。 */
export function handed(s: State, list: Entry[]) {
  const rents = list.filter((e) => e.in);
  const fees = list.filter((e) => e.out);
  const rent = rents.reduce((t, e) => t + e.in, 0);
  const fee = fees.reduce((t, e) => t + e.out, 0);
  const where = new Map<string, string[]>();
  for (const e of rents) where.set(label(s, e.units), [...(where.get(label(s, e.units)) ?? []), e.rentOf]);
  return {
    rent,
    fee,
    net: rent - fee,
    /** 例如「3 樓 2026-07、2026-08」。 */
    periods: [...where].map(([unit, of]) => `${unit} ${of.join('、')}`).join('；'),
    /** 怎麼算的，一句話。 */
    how: `代收 ${rents.length} 期租金 ${R.money(rent)} 元，${fees.length ? `扣 ${fees.length} 個月的代管費 ${R.money(fee)} 元` : '代管費上次扣過了'}`,
    lines: list.map((e) => `${e.date}，${e.item}，${e.in ? '收' : '扣'} ${R.money(e.in || e.out)} 元`),
  };
}
export const deliveredEntries = (s: State, x: { ids: string[] }): Entry[] => s.entries.filter((e: Entry) => x.ids.includes(e.id));
export type MandateStep = 'finding' | 'draft' | 'signing' | 'waiting' | 'running' | 'returning' | 'done';
export const mandateEnd = (c: Case): string => R.mandateEnd(c);
export function backItems(s: State, m: Case) {
  const back = m.back ?? {};
  const deps: Deposit[] = R.deposits(s).filter((d: Deposit) => d.at === 'agent' && keeperOf(s, d) === m);
  const { net, how } = agentHolds(s, m);
  const living = s.cases.filter((c: Case) => c.type === 'lease' && c.movedIn && !c.movedOut && !c.closedOn && !startedNext(s, c) && share(c.units, m.units));
  const ownTurn = addDays(mandateEnd(m), 4);
  return [
    { key: 'money', title: '代收的租金', done: net === 0, note: net ? `${how}，${net > 0 ? `要交給你 ${R.money(net)} 元` : `你要補給${m.who} ${R.money(-net)} 元`}` : '都交給你了' },
    ...(deps.length || back.deposit ? [{ key: 'deposit', title: '押金', done: !deps.length, note: deps.length ? `${m.who}要交給你 ${R.money(sum(deps))} 元` : `${back.deposit} 交給你了`, deps }] : []),
    { key: 'docs', title: '契約與點交文件', done: !!back.docs, note: back.docs ? `${back.docs} 收到` : '' },
    { key: 'keys', title: '鑰匙', done: !!back.keys, note: back.keys ? `${back.keys} 收到` : '' },
    // 過戶之後，房客改付給買方，由賣房那一頁通知
    ...((living.length && !s.transfer) || back.notice
      ? [{ key: 'notice', title: '通知房客改付給你', done: !!back.notice, waiting: !back.notice && s.today < ownTurn, note: back.notice ? `${back.notice} 已通知` : s.today < ownTurn ? `由${m.who}通知。${ownTurn} 還沒通知，再由你通知` : `${m.who}還沒通知，請你通知${living.map((c: Case) => c.who).join('、')}` }]
      : []),
  ] as { key: string; title: string; done: boolean; note: string; waiting?: boolean; deps?: Deposit[] }[];
}
export function mandateStep(s: State, m: Case): MandateStep {
  if (m.stage === 'recruit') return 'finding';
  if (m.stage !== 'signed') return m.stage;
  if (s.today < m.from) return 'waiting';
  // 過戶不會讓委託契約自動結束；代管的對象換人由 AssetRules 判斷
  if (s.today <= mandateEnd(m)) return 'running';
  return backItems(s, m).every((i) => i.done) ? 'done' : 'returning';
}

/* ---------- 押金結清之後的去向 ---------- */
/** 退了多少、抵了什麼。還沒退的回 null。續約退掉的差額不算在內。 */
export function depositResult(s: State, c: Case): { total: number; back: number; rent: number; fix: number; comp: number } | null {
  const all = bundleOf(s, c);
  const gone = all.flatMap((x) => depositsOf(s, x)).filter((d) => d.at === 'tenant' && !isExcess(s, d));
  if (!gone.length) return null;
  const mine = s.entries.filter((e: Entry) => all.some((x) => x.id === e.caseId) && live(s, e));
  const got = (test: (e: Entry) => boolean) => mine.filter(test).reduce((t: number, e: Entry) => t + e.in, 0);
  return {
    total: sum(gone),
    back: gone.reduce((t, d) => t + s.entries.filter((e: Entry) => e.dep === d.id && e.move === 'tenant').at(-1).out, 0),
    rent: got((e) => e.settle && e.cat === '租金'),
    fix: got((e) => e.settle && e.cat === '押金扣下'),
    comp: got((e) => e.cat === '補償'),
  };
}

/* ---------- 補記過去的日期：合不合理 ---------- */
const FOREVER = '9999-12-31';
/** 借用沒有定日期時，迄日記成 FOREVER（AssetRules 的「沒有結束日」）。畫面上不會出現這個日子。 */
export const NO_END = FOREVER;
/** 現在做這件事會被擋下的原因。空字串是可以。按鈕先問這裡，做不到就先說明。 */
export const whyNot = (s: State, action: object): string => act(s, action).blocked;
const notYet = (s: State, d: string) => (!isDate(d) ? '日期還沒填。' : d > s.today ? `今天是 ${s.today}，還沒到這一天。請填真的發生的日期。` : '');
/** 借到哪天，一句話。 */
export const untilText = (to: string) => (to === FOREVER ? '沒有定到哪天' : `到 ${to}`);
/** 每一種日期填得對不對。空字串是可以；畫面和動作問同一份。 */
export const badDay = {
  moveIn(s: State, c: Case, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    if (d < c.from) return `租期 ${c.from} 才開始，入住不能更早。`;
    if (d < c.signedOn) return `租約 ${c.signedOn} 才簽好，入住不能更早。`;
    if (d > c.to) return `租期只到 ${c.to}。`;
    const before = s.cases.find((o: Case) => o !== c && o.type === 'lease' && share(o.units, c.units) && o.movedOut > d);
    if (before) return `${before.who} ${before.movedOut} 才搬走，${c.who}不能更早入住。`;
    const used = s.regs.find((r: any) => r.kind !== 'empty' && !r.replaced && share(r.units, c.units) && (r.from > d || (r.kind === 'lend' ? r.leftOn : r.to) >= d));
    const by = used?.kind === 'self' ? '你' : used?.who;
    return used ? `這裡記了${by}從 ${used.from} 用到 ${(used.kind === 'lend' ? used.leftOn : used.to) ?? '現在'}，${c.who}入住不能更早。` : '';
  },
  moveOut(s: State, c: Case, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    if (d < c.movedIn) return `${c.who} ${c.movedIn} 才入住，搬走不能更早。`;
    const paid = periodsOf(s, c).filter((p) => p.paid > 0 && p.from > d).at(-1);
    if (!paid) return '';
    const agent = s.entries.some((e: Entry) => e.caseId === c.id && e.period === paid.key && e.by === 'agent' && live(s, e));
    return `${paid.from.slice(0, 7)} 那一期租金已經記了收到，搬走不能早於 ${paid.from}。真的更早搬走，${agent ? '要先請業者更正那筆租金' : '先更正那筆租金'}。`;
  },
  /** 自己住、借用的人搬走。過戶之後才搬的，不能早於過戶那天。 */
  leaveUse(s: State, unit: string, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    const r = s.regs.find((x: any) => x.id === R.useOf(s, unit).regId);
    if (r && d < r.from) return `${r.from} 才${r.kind === 'self' ? '開始自己住' : `借給${r.who}`}，搬走不能更早。`;
    return s.transfer && d < s.transfer.date ? `${s.transfer.date} 就過戶了，這裡只記過戶之後的搬走。` : '';
  },
  /** 退押金、結清：房客搬走以後才會發生。 */
  settle(s: State, c: Case, d: string): string {
    return notYet(s, d) || (d < c.movedOut ? `${c.who} ${c.movedOut} 才搬走，退押金和結清不能更早。` : '');
  },
  /** 新謄本不能比現在這一份舊：以列印日期最新的為準（GLOSSARY「所有權部」）。 */
  newCopy(s: State, d: string): string {
    return notYet(s, d) || (d < s.title.printedOn ? `現在這一份是 ${s.title.printedOn} 的，新的不能比它舊。` : '');
  },
  sell(s: State, d: string): string {
    return notYet(s, d) || (d < s.asset.submittedOn ? `這間房子 ${s.asset.submittedOn} 才登錄，這裡沒有更早的紀錄。` : '');
  },
  transfer(s: State, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    const sale = saleOf(s);
    if (sale && d < sale.signedOn) return `買賣契約 ${sale.signedOn} 才簽，過戶不能更早。`;
    // 過戶之後才發生的事不會是賣方的：有比過戶日晚的紀錄，就是其中一個日期記錯了
    const after: [string, string][] = [];
    for (const c of s.cases.filter((x: Case) => x.type !== 'sale' && x.stage === 'signed')) {
      const where = label(s, c.units);
      after.push([c.signedOn, `${where}和${c.who}簽約`]);
      if (c.type !== 'lease') continue;
      if (c.movedIn) after.push([c.movedIn, `${where}${c.who}入住`]);
      if (c.movedOut && c.endedBy !== '續約') after.push([c.movedOut, `${where}${c.who}搬走`]);
      for (const p of periodsOf(s, c)) if (p.paid) after.push([p.due, `${where}${s.entries.some((e: Entry) => e.caseId === c.id && e.period === p.key && e.by === 'agent') ? '業者代收' : '收'}了 ${p.from.slice(0, 7)} 的租金`]);
    }
    if (s.title) after.push([s.title.printedOn, '謄本上的所有權人還是你']);
    for (const r of s.regs.filter((x: any) => !x.replaced)) after.push([r.from, `${label(s, r.units)}${r.kind === 'empty' ? '搬空' : r.kind === 'self' ? '自己住' : `借給${r.who}`}`]);
    const hit = after.filter(([day]) => day > d).sort((a, b) => (a[0] < b[0] ? 1 : -1))[0];
    return hit ? `${hit[0]} 還記了「${hit[1]}」，過戶不能比它早。真的更早過戶，要先更正那一筆。` : '';
  },
};
/** 過戶以前一定要先辦完的事。沒有就回 null。 */
export function transferBlock(s: State): { why: string; c?: Case } | null {
  // 土地登記規則第 141 條：查封登記沒有塗銷以前，地政機關停止辦和權利有關的新登記。（條文只讀到臺北市法規網站的搜尋摘要，沒讀到原文。）產品規格沒有寫（說明的待決定題目）
  if (seizureOf(s)) return { why: '房子有查封登記，地政機關不會辦過戶。查封塗銷之後，換一份新的謄本再來。' };
  const named = (c: Case) => caseName(s, c);
  const open = s.cases.find((c: Case) => c.type !== 'sale' && !c.closedOn && !c.rescindedOn && c.stage !== 'signed');
  if (open) return { c: open, why: `${named(open)}還沒簽完。過戶以前，要先簽好或先不辦。` };
  const wait = s.cases.find((c: Case) => c.rescind && !c.rescindedOn);
  if (wait) return { c: wait, why: `${named(wait)}正在等房客同意解除。過戶以前，要先等到結果或收回。` };
  // 規格沒寫過戶前沒結清怎麼辦。最保守：這筆錢是你和前房客之間的，先結清才過戶
  const owe = s.cases.find((c: Case) => c.type === 'lease' && ['settle', 'refund'].includes(stepOf(s, c)));
  return owe ? { c: owe, why: cj(`${label(s, owe.units)}和${owe.who}的錢還沒結清。過戶以前，要先結清。`) } : null;
}
/** 過戶前一刻的樣子。過戶那天先記好的搬空、搬走、塗銷都算在內；過戶之後才記的不算。 */
export const beforeSale = (s: State): State => (s.transfer ? { ...s, ...s.atSale, transfer: null, atSale: null } : s);

/* ---------- 賣掉 ---------- */
export function saleTodos(s: State): { id: string; text: string; note: string; done: boolean }[] {
  const sale = saleOf(s);
  // 還沒簽買賣契約時先看一遍：規則相同，只是假設今天就賣
  const at = sale ? s : { ...s, cases: [...s.cases, { id: 'preview', type: 'sale', units: s.units.map((u: any) => u.id), stage: 'signed', who: '買方' }] };
  const strip = (t: string) => cj(t.replace(/陳先生/g, '你').replace('你你', '你'));
  const list = R.todos(at).map((t: any) => {
    const [text, note] = strip(t.text).replace(/）$/, '').split('（');
    const n = note ?? '';
    return { id: t.id, text: text.replace('代管契約', '委託'), note: t.id === 'mortgage' ? '在地政事務所辦' : n.replace('整棟委託管理，', '').replace('委託管理，', '，'), done: t.done };
  });
  const agents: Deposit[] = R.deposits(s).filter((d: Deposit) => d.at === 'agent' && !(caseOf(s, d.caseId)?.closedOn));
  agents.forEach((d) => list.push({ id: `back-${d.id}`, text: cj(`${label(s, d.units)}押金從業者拿回來`), note: `${R.money(d.amount)} 元在${holderName(s, d)}，要先回到你手上才能交給買方`, done: false }));
  return list;
}

/* ---------- 動作 ---------- */
const SOLD_DOC = '所有權移轉登記紀錄';
class Stop extends Error {}
const stop = (m: string): never => {
  throw new Stop(cj(m));
};
const isDate = (d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d ?? '');
const past = (s: State, d: string, what = '日期') => {
  if (!isDate(d)) stop(`${what}還沒填。`);
  if (d > s.today) stop(`今天是 ${s.today}，還沒到這一天。`);
};
const nid = (s: State, p: string) => p + ++s.seq;
const log = (s: State, c: Case, text: string) => (c.log ??= []).push({ on: s.today, text: cj(text) });
const doc = (s: State, name: string, on: string, onId?: string, info: string[] = []) => {
  const d = { id: nid(s, 'd'), name: cj(name), on, onId, date: s.today, info };
  s.docs.push(d);
  return d.id;
};
const dropDocs = (s: State, test: (d: any) => boolean) => (s.docs = s.docs.filter((d: any) => !test(d)));
const get = (s: State, id: string, type = 'lease'): Case => {
  const c = caseOf(s, id);
  return c && c.type === type ? c : stop('找不到這一件。');
};
/** 當作那一天在做這件事，做完回到今天。補記過去的日期用。 */
function asOf(s: State, day: string, go: () => void) {
  const now = s.today;
  s.today = day;
  go();
  s.today = now;
}
const allow = (why: string) => why && stop(why);
/** 補記的那一天不是今天時，經過裡寫出來。 */
const onDay = (s: State, day: string) => (day === s.today ? '' : `${day} `);
/** 一筆反向的帳：記錯的那筆和它互相抵掉，兩筆都留著（ADR-0015 只增不改）。 */
function reverse(s: State, e: Entry) {
  e.group ??= e.id;
  s.entries.splice(s.entries.indexOf(e) + 1, 0, { ...e, id: nid(s, 'e'), item: `取消記錯的：${e.item}`, in: e.out, out: e.in, dep: undefined, move: undefined, fix: 'reverse', fixes: e.id });
}
/** 房子過戶後，賣方還能做的事（AssetRules 的清單，加上 #1584：已還屋、錢還沒結清的仍由舊持有人結算）。 */
const AFTER_SALE = ['rent', 'fixRent', 'voidEntry', 'goto', 'deliver', 'undeliver', 'back', 'unback', 'toAgent', 'settle', 'rescindRefund', 'vacated', 'untransfer', 'unBuyer', 'unnotify', 'unclear'];

const ownerOnly = (row: string) => row.split(' ')[1];
/** 核對結果，一行一件。 */
const checkLines = (s: State): string[] => {
  const t: Title = s.title;
  return [`建號：${titleNo(s.asset)}`, `所有權人：${t.owners.map((o: Owner) => o.name + (t.hold === 'common' ? ` ${shareText(o)}` : '')).join('、')}，${HOLD[t.hold]}`, `登記日期：${mineOf(t).on}，${mineOf(t).cause}`, R.limits(s)];
};
const MORE: Record<string, (s: State, a: any) => void> = {
  /* 登錄（#1586：不問型態與租金；核對後單位才成立） */
  submit(s, a) {
    if (s.asset && !['form', 'failed'].includes(s.asset.stage)) stop('已經送出了。');
    const { name, address, count, file, gotOn, city, town, section, buildNo, branchNo, claim } = a;
    if (gotOn > s.today) stop('謄本取得日不能晚於今天。');
    s.asset = { name, address, count, file, gotOn, city, town, section, buildNo, branchNo, claim, word: count > 1 ? '層' : '間', stage: 'review', submittedOn: s.today };
  },
  unsubmit(s) {
    if (s.asset?.stage !== 'review') stop('已經核對好了，不能再收回。');
    s.asset.stage = 'form';
  },
  /** 沒通過：留在同一份申請，修正後重新送出（ADR-0028 決議 3）。 */
  reject(s, a) {
    if (s.asset?.stage !== 'review') stop('現在沒有在核對。');
    Object.assign(s.asset, { stage: 'failed', fail: a.why });
  },
  approve(s, a) {
    if (s.asset?.stage !== 'review') stop('現在沒有在核對。');
    s.asset.stage = 'ready';
    s.asset.readyOn = s.today;
    s.units = Array.from({ length: s.asset.count }, (_, i) => ({ id: `u${i + 1}`, name: s.asset.count === 1 ? '整間' : `${i + 1} 樓`, floor: i + 1 }));
    s.title = titleOf(a.result ?? 'plain', s.asset, s.today);
    s.docs.push({ id: 'deed', name: '登記謄本', on: 'asset', date: s.asset.submittedOn, info: [`檔案：${s.asset.file}`, `謄本日期：${s.title.printedOn}`, '登錄時你放進來的'] });
    s.docs.push({ id: 'check', name: '核對結果', on: 'asset', date: s.today, info: checkLines(s) });
  },
  /** 登記標示：屋主照謄本填，平台不核對，得之後再補（ADR-0120）。 */
  mark(s, a) {
    s.mark = a.mark;
  },

  /* 換一份新的謄本再核對。核對好以前，畫面仍是舊的那一份（#1615，系統還沒做） */
  newCopy(s, a) {
    if (!s.title) stop('還沒核對好。');
    if (s.recheck?.stage === 'review') stop('已經有一份新謄本在核對。');
    allow(badDay.newCopy(s, a.gotOn));
    s.recheck = { file: a.file, gotOn: a.gotOn, submittedOn: s.today, stage: 'review' };
  },
  dropCopy(s) {
    if (!s.recheck) stop('現在沒有新謄本在核對。');
    s.recheck = null;
  },
  copyFail(s, a) {
    if (s.recheck?.stage !== 'review') stop('現在沒有新謄本在核對。');
    Object.assign(s.recheck, { stage: 'failed', fail: a.why });
  },
  copyPass(s, a) {
    if (s.recheck?.stage !== 'review') stop('現在沒有新謄本在核對。');
    const now = nextTitle(s, a.change ?? 'same');
    (s.titles ??= []).push({ ...s.title, limitsText: R.limits(s) });
    s.title = now;
    s.recheck = null;
    if (!now.limits.some((x) => x.kind === 'mortgage')) s.mortgageCleared = null;
    doc(s, '登記謄本', 'asset', undefined, [`檔案：${now.file}`, `謄本日期：${now.printedOn}`, '換上的新謄本']);
    doc(s, '核對結果', 'asset', undefined, checkLines(s));
  },

  /* 共有人同意書：一件契約一份，平台核對過才算（ADR-0031 決議 8） */
  consent(s, a) {
    const c = caseOf(s, a.id) ?? stop('找不到這一件。');
    if (c.stage !== 'draft') stop('已經送簽，不能再放同意書。');
    if (pendingConsent(c)) stop('已經有一份同意書在核對。要換一份，請先收回它。');
    const known = others(s).map(rowKey);
    if (!a.rows.length || a.rows.some((x: string) => !known.includes(x))) stop('請選這份文件上有哪幾位共有人同意。');
    (c.consents ??= []).push({ id: nid(s, 'k'), rows: a.rows, file: a.file, kind: a.kind, on: s.today, stage: 'review' });
    log(s, c, '放進共有人同意書，等平台核對');
  },
  consentOk(s, a) {
    const c = caseOf(s, a.id);
    const x = (c && pendingConsent(c)) ?? stop('現在沒有同意書在核對。');
    x.stage = 'ok';
    doc(s, x.kind, 'case', c.id, [`檔案：${x.file}`, `同意的共有人：${x.rows.map(ownerOnly).join('、')}`]);
    log(s, c, `${x.kind}核對通過`);
  },
  consentBack(s, a) {
    const c = caseOf(s, a.id);
    const x = (c && pendingConsent(c)) ?? stop('現在沒有同意書在核對。');
    x.stage = 'back';
    log(s, c, `${x.kind}被退回，要換一份`);
  },
  unconsent(s, a) {
    const c = caseOf(s, a.id);
    if (!c || !pendingConsent(c)) stop('只有核對中的同意書能收回。');
    c.consents = consentsOf(c).filter((x: Consent) => x.stage !== 'review');
    log(s, c, '收回共有人同意書');
  },

  /* 誰在用：登記與更正（#1586 使用紀錄：只增不改，換登記時舊的填結束日） */
  use(s, a) {
    const prev = JSON.stringify(s.regs.filter((r: any) => r.units.includes(a.unit)));
    const id = nid(s, 'r');
    const from = a.from ?? s.today;
    if (a.kind === 'empty' && a.from) allow(badDay.leaveUse(s, a.unit, from));
    const r = R.apply(s, { type: 'register', id, kind: a.kind, units: [a.unit], who: a.who, from, to: a.to });
    if (r.blocked) stop(r.blocked);
    s.regs = r.state.regs;
    s.seq = r.state.seq;
    const now = s.regs.find((x: any) => x.id === id);
    now.prev = prev;
    if (a.file) doc(s, `${label(s, [a.unit])}借用契約`, 'reg', id, [`檔案：${a.file}`, `借給：${a.who}`, `期間：${s.today} ${a.to === FOREVER ? '起，沒有定日期' : `到 ${a.to}`}`]);
  },
  unuse(s, a) {
    const r = s.regs.find((x: any) => x.id === a.id);
    if (!r?.prev || r.replaced) stop('這一筆不能更正。');
    if (s.regs.some((x: any) => x !== r && !x.replaced && x.units.includes(r.units[0]) && Number(x.id.slice(1)) > Number(r.id.slice(1)))) stop('之後還有新的登記，請先更正後來那一筆。');
    if (s.cases.some((c: Case) => c.type === 'lease' && c.units.includes(r.units[0]) && c.movedIn && c.movedIn >= r.from && !(c.movedOut && c.movedOut <= r.from))) stop('之後已經有房客入住，這一筆不能改。');
    r.replaced = true;
    r.void = s.today;
    for (const p of JSON.parse(r.prev)) Object.assign(s.regs.find((x: any) => x.id === p.id), { to: null, leftOn: undefined, replaced: undefined, plannedTo: undefined }, p);
    dropDocs(s, (d) => d.on === 'reg' && d.onId === r.id);
  },

  /* 還沒簽好之前：填內容、收回來改、不辦了 */
  terms(s, a) {
    const c = caseOf(s, a.id) ?? stop('找不到這一件。');
    if (!['recruit', 'draft'].includes(c.stage)) stop('已經送出簽名，要先收回來才能改。');
    if (c.renewOf) return MORE.renewTerms(s, a);
    if (c.stage === 'draft') c.who = a.who;
    for (const step of [...(c.stage === 'recruit' ? [{ type: 'agree', id: a.id, who: a.who }] : []), { ...a, type: 'fillTerms' }]) {
      const r = R.apply(s, step);
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
    }
    get(s, a.id, c.type).email = a.email;
  },
  pullBack(s, a) {
    const c = caseOf(s, a.id);
    if (c?.stage !== 'signing') stop('現在沒有在等簽名。');
    c.stage = 'draft';
    log(s, c, `把寄給${c.who}的文件收回來`);
  },
  drop(s, a) {
    const c = caseOf(s, a.id);
    if (!['recruit', 'draft'].includes(c?.stage)) stop('這一件已經寄出或簽好，不能直接拿掉。');
    s.cases = s.cases.filter((x: Case) => x !== c);
  },
  /* 自己放進來的文件 */
  putDoc(s, a) {
    doc(s, a.name, a.on, a.onId, [`檔案：${a.file}`]);
    s.docs.at(-1).own = true;
  },
  dropDoc(s, a) {
    if (!s.docs.find((d: any) => d.id === a.id)?.own) stop('這份文件是辦事時產生的，不能拿掉。');
    dropDocs(s, (d) => d.id === a.id);
  },

  /* 每月租金 */
  rent(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '收到的日期');
    const p = periodsOf(s, c).find((x) => x.key === a.period) ?? stop('請選是哪一期。');
    if (p.due > s.today) stop(`這一期 ${p.due} 才要付。`);
    if (p.due > lastDue(s)) stop(`房子 ${s.transfer.date} 過戶了，${p.due} 到期的租金歸買方。`);
    if (a.amount > p.left) stop(`這一期只剩 ${R.money(p.left)} 元沒收。`);
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}租金，${p.from.slice(0, 7)}`), in: a.amount, out: 0, cat: '租金', units: c.units.slice(), caseId: c.id, period: p.key, rentOf: p.from.slice(0, 7), ...(s.transfer ? { late: 'sold' } : c.closedOn ? { late: 'closed' } : {}) });
    if (c.closedOn || s.transfer) log(s, c, `${onDay(s, a.date)}收到${c.who}欠的租金 ${R.money(a.amount)} 元`);
    renewals(s);
  },
  /** 更正租金：從租約這裡改，不從現金帳改（#1587「要改回到來源更正」）。 */
  fixRent(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    const c = get(s, e.caseId);
    const p = periodsOf(s, c).find((x) => x.key === e.period);
    if (!canFix(s, e)) stop(s.transfer ? '房子已經賣掉，過戶以前記的帳不能改。' : '這份租約已經結清，不能再改。');
    if (p && a.amount > p.left + e.in) stop(`這一期只要收 ${R.money(p.amount)} 元。`);
    amend(s, e, { ...e, in: a.amount, date: a.date ?? e.date });
  },
  /** 更正一般的收支：項目、日期、收付方向、金額、類別、單位都能改。 */
  fixEntry(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    if (!e || e.dep || e.period || e.settle || e.by === 'agent') stop('這一筆不能在這裡更正。');
    amend(s, e, { ...e, item: a.item, date: a.date, in: a.dir === 'in' ? a.amount : 0, out: a.dir === 'in' ? 0 : a.amount, cat: a.cat, units: a.units });
  },
  /** 整筆不該記：只加反向的那一筆。 */
  voidEntry(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    if (!e || !live(s, e) || e.dep) stop('這一筆不能取消。');
    if (e.by === 'agent') stop('這一筆是業者記的，要由業者更正。');
    if (!canFix(s, e)) stop(s.transfer ? '房子已經賣掉，過戶以前記的帳不能改。' : '這份租約已經結清，不能再改。');
    reverse(s, e);
  },

  /* 收押金、取消押金紀錄（留下反向的一筆） */
  collect(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '收到的日期');
    const { short, list } = depositState(s, c);
    if (!short) stop('押金已經收齊了。');
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}押金${list.length ? '，補收差額' : ''}`), in: short, out: 0, cat: '押金', units: c.units.slice(), caseId: c.id, dep: nid(s, 'p'), holder: 'seller' });
    log(s, c, `收到押金 ${R.money(short)} 元`);
  },
  /** 押金約定由業者保管（asset-lifecycle 的假資料）。畫面上沒有這個動作，只給起點用。 */
  addDepositAtAgent(s, a) {
    const c = get(s, a.id);
    const m = agentOf(s, c) ?? stop('這裡沒有業者在管。');
    s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`${label(s, c.units)}押金，${m.who}保管`), in: c.deposit, out: 0, cat: '押金', units: c.units.slice(), caseId: c.id, dep: nid(s, 'p'), holder: 'agent', heldBy: m.id });
    log(s, c, `押金 ${R.money(c.deposit)} 元由${m.who}收下`);
  },
  uncollect(s, a) {
    const c = get(s, a.id);
    if (c.movedIn && !c.renewOf) stop('房客已經入住，要先取消入住紀錄。');
    const e = s.entries.filter((x: Entry) => x.caseId === c.id && x.dep && !x.move && !x.fromRenewal).at(-1) ?? stop('沒有收過押金。');
    reverse(s, e);
    delete e.dep;
    log(s, c, '更正：取消收到押金的紀錄');
  },

  /* 入住與取消入住 */
  moveIn(s, a) {
    const c = get(s, a.id);
    const day = a.date ?? s.today;
    allow(badDay.moveIn(s, c, day));
    const before = JSON.stringify(s.regs.filter((r: any) => share(r.units, c.units)));
    asOf(s, day, () => {
      const r = R.apply(s, { type: 'handIn', id: a.id });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
    });
    const now = get(s, a.id);
    now.before = before;
    agentRents(s, s.today);
    log(s, now, `${onDay(s, day)}${now.who}入住${a.by ? `，${a.by}辦的點交` : ''}`);
  },
  unmoveIn(s, a) {
    const c = get(s, a.id);
    if (!c.before) stop('這一筆不是在這裡記的，不能取消。');
    if (s.entries.some((e: Entry) => e.caseId === c.id && e.period && live(s, e))) stop('已經記過這位房客的租金，要先更正租金才能取消入住。');
    if (c.leavingOn || renewalOf(s, c)) stop('已經在辦搬走或續約，不能取消入住。');
    s.regs = [...s.regs.filter((r: any) => !share(r.units, c.units)), ...JSON.parse(c.before)];
    c.movedIn = null;
    delete c.before;
    dropDocs(s, (d) => d.onId === c.id && d.name.endsWith('點交紀錄'));
    log(s, c, '更正：取消入住紀錄');
  },

  /* 登錄之前就有房客：補上現在的租約（規格沒寫，見說明的缺口） */
  existing(s, a) {
    if (a.from > s.today) stop('這裡只補已經開始的租約。還沒開始的，請用「出租」。');
    const id = nid(s, 'c');
    let x = s;
    for (const act of [{ type: 'arrange', kind: 'lease', units: [a.unit], id }, { type: 'agree', id, who: a.who }, { type: 'fillTerms', id, from: a.from, to: a.to, rent: a.rent, deposit: a.deposit }, { type: 'sendSign', id }, { type: 'signed', id }]) {
      const r = R.apply(x, act);
      if (r.blocked) stop(r.blocked);
      x = r.state;
    }
    Object.assign(s, x);
    const c = get(s, id);
    Object.assign(c, { signedOn: a.from, movedIn: a.from, recordFrom: s.today, email: a.email, paper: true });
    Object.assign(s.docs.at(-1), { info: [`檔案：${a.file}`, `房客：${a.who}`, `租期：${a.from} 到 ${a.to}`] });
    if (a.deposit) s.entries.push({ id: nid(s, 'e'), date: a.from, item: cj(`${label(s, c.units)}押金，登錄前就收的`), in: a.deposit, out: 0, cat: '押金', units: c.units.slice(), caseId: id, dep: nid(s, 'p'), holder: 'seller' });
    log(s, c, '補上登錄之前就有的租約');
  },
  /* 補錯了：整份拿掉重填。記過租金就不能拿掉，要先更正那幾筆 */
  unexisting(s, a) {
    const c = get(s, a.id);
    if (!c.paper || c.movedOut) stop('這一件不能拿掉。');
    if (s.entries.some((e: Entry) => e.caseId === c.id && e.cat !== '押金' && !R.voided(s, e))) stop('已經記過租金，要先更正那幾筆。');
    if (s.cases.some((x: Case) => x.renewOf === c.id)) stop('續約已經在辦，要先拿掉續約。');
    s.entries = s.entries.filter((e: Entry) => e.caseId !== c.id);
    dropDocs(s, (d) => d.onId === c.id);
    s.cases = s.cases.filter((x: Case) => x.id !== c.id);
  },

  /* 房客要搬走、更正與取消（#1585） */
  leave(s, a) {
    const c = get(s, a.id);
    if (renewalOf(s, c)) stop('續約還在辦。要先不續約，才能記房客要搬走。');
    if (a.date < s.today) stop(`最後一天不能早於今天 ${s.today}。`);
    if (a.date > c.to) stop(`租約只到 ${c.to}，最後一天不能更晚。要住更久請用續約。`);
    Object.assign(c, { leavingOn: s.today, leaveDate: a.date, leaveWhy: a.date < c.to ? '雙方說好提早搬' : '租約到期不續' });
    log(s, c, `記下${c.who}住到 ${a.date}，${c.leaveWhy}`);
  },
  unleave(s, a) {
    const c = get(s, a.id);
    if (s.today > c.to) stop('租期已經滿了，不能取消。要繼續租，請用續約。');
    if (a.told) {
      c.leaveAsk = { on: s.today, until: min(addDays(s.today, 7), addDays(c.leaveDate, -1)) };
      if (c.leaveAsk.until < s.today) stop('明天就要搬了，來不及請房客同意。');
      log(s, c, `請${c.who}同意不搬了`);
      return;
    }
    Object.assign(c, { leavingOn: null, leaveDate: null, leaveWhy: null, leaveAsk: null });
    log(s, c, a.agreed ? `${c.who}同意不搬了` : `更正：取消搬走的紀錄。${a.why}`);
  },
  unleaveDrop(s, a) {
    const c = get(s, a.id);
    c.leaveAsk = null;
    log(s, c, '不請房客同意了，照原本的日子搬');
  },
  /** 到期沒搬：記下通知（#1585「承租人不搬」：停在原處，使用仍是原承租人）。 */
  ask(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '通知的日期');
    c.asked = a.date;
    doc(s, `${label(s, c.units)}請房客搬走的通知`, 'case', c.id, [...(a.file ? [`檔案：${a.file}`] : []), `通知：${c.who}`, `通知日期：${a.date}`]);
    log(s, c, `${a.date} 通知${c.who}搬走`);
  },
  moveOut(s, a) {
    const c = get(s, a.id);
    if (renewalOf(s, c)) stop('續約還在辦。要先不續約，才能記房客搬走。');
    const day = a.date ?? s.today;
    if (c.movedIn) allow(badDay.moveOut(s, c, day));
    asOf(s, day, () => {
      const r = R.apply(s, { type: 'handOut', id: a.id });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
    });
    const now = get(s, a.id);
    now.leaveWhy ??= day < now.to ? '雙方說好提早搬' : '租約到期不續';
    const paper = s.docs.filter((d: any) => d.onId === now.id && d.name.endsWith('還屋點交紀錄')).at(-1);
    paper.info = [`房客：${now.who}`, `搬走日期：${day}`];
    // 經過的日期寫實際搬走那天；晚補的另外註明
    now.log.push({ on: day, text: cj(`${now.who}搬走，鑰匙交回${a.by ? `，${a.by}辦的點交` : ''}${day === s.today ? '' : `（${s.today} 補記）`}`) });
  },
  unmoveOut(s, a) {
    const c = get(s, a.id);
    if (c.closedOn) stop('已經結清了，要先取消結清。');
    if (s.cases.some((x: Case) => x !== c && x.type === 'lease' && x.movedIn && x.movedIn >= c.movedOut && share(x.units, c.units))) stop('新房客已經入住，不能取消。');
    if (s.regs.some((r: any) => !r.replaced && r.from >= c.movedOut && share(r.units, c.units))) stop('搬走之後已經登記別人在用，要先更正那一筆。');
    c.movedOut = null;
    if (!c.leaveDate) c.leavingOn = null;
    dropDocs(s, (d) => d.onId === c.id && d.name.endsWith('還屋點交紀錄'));
    log(s, c, '更正：取消搬走的紀錄');
  },

  /* 退押金並結清：扣下的押金算收入（#1587），欠的租金先抵（條例第 7 條） */
  settle(s, a) {
    const c = get(s, a.id);
    if (!c.movedOut) stop('房客還沒搬走。');
    allow(badDay.settle(s, c, a.date));
    // 續約開始後上一份還欠租時，押金和欠租都在上一份：兩份一起結清
    const all = bundleOf(s, c);
    const deps = all.flatMap((x) => depositsOf(s, x)).filter((d) => d.held);
    if (deps.some((d) => d.at === 'agent')) stop('押金還在業者那裡，要先交回給你。');
    const total = sum(deps);
    const rentPart = a.rentPart ?? 0;
    const fixPart = a.fixPart ?? 0;
    if (rentPart + fixPart > total) stop(`押金只有 ${R.money(total)} 元，不能扣超過。`);
    const units = c.units.slice();
    let rest = rentPart;
    for (const { of, ...p } of all.flatMap((o) => dueAll(s, o).map((q) => ({ ...q, of: o })))) {
      const x = Math.min(rest, p.left);
      if (x <= 0) break;
      s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}租金，${p.from.slice(0, 7)}，從押金抵`), in: x, out: 0, cat: '租金', units, caseId: of.id, period: p.key, rentOf: p.from.slice(0, 7), settle: true });
      rest -= x;
    }
    if (fixPart) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金扣下：${a.why}`), in: fixPart, out: 0, cat: '押金扣下', units, caseId: c.id, settle: true });
    const owed = owedAtEnd(s, c);
    if (owed && !a.owedWhy) stop(`還有 ${R.money(owed)} 元租金沒收，要寫為什麼先結清。`);
    let back = total - rentPart - fixPart;
    for (const d of deps) {
      const out = Math.min(back, d.amount);
      back -= out;
      s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金退還${c.who}`), in: 0, out, amount: d.amount, cat: '押金', units, caseId: d.caseId, dep: d.id, move: 'tenant' });
    }
    if (total) doc(s, `${label(s, units)}押金退還證明`, 'case', c.id, [`房客：${c.who}`, `押金：${R.money(total)} 元`, `退還：${R.money(total - rentPart - fixPart)} 元`, ...(rentPart ? [`抵沒付的租金：${R.money(rentPart)} 元`] : []), ...(fixPart ? [`扣下：${R.money(fixPart)} 元，${a.why}`] : [])]);
    Object.assign(c, { closedOn: s.today, endedBy: c.leaveWhy ?? '租約到期不續', owedWhy: owed ? a.owedWhy : undefined, settledWith: all.filter((x) => x !== c).map((x) => x.id) });
    for (const x of all.filter((o) => o !== c)) {
      Object.assign(x, { closedOn: s.today, movedOut: addDays(startedNext(s, x)!.from, -1), endedBy: '續約' });
      log(s, x, '和續約那一份一起結清');
    }
    log(s, c, total ? `押金 ${R.money(total)} 元，退還 ${R.money(total - rentPart - fixPart)} 元${rentPart ? `，抵租金 ${R.money(rentPart)} 元` : ''}${fixPart ? `，扣修理費 ${R.money(fixPart)} 元` : ''}，結清` : '結清');
  },
  unsettle(s, a) {
    const c = get(s, a.id);
    if (!c.closedOn || c.endedBy === '續約') stop('這一件不能取消結清。');
    const all = bundleOf(s, c);
    s.entries.filter((e: Entry) => all.some((x) => x.id === e.caseId) && e.settle && live(s, e)).forEach((e: Entry) => reverse(s, e));
    for (const d of all.flatMap((x) => depositsOf(s, x)).filter((x) => x.at === 'tenant')) {
      const m = s.entries.filter((e: Entry) => e.dep === d.id && e.move === 'tenant').at(-1);
      s.entries.push({ ...m, id: nid(s, 'e'), date: s.today, item: `取消記錯的：${m.item}`, in: m.out, out: 0, move: 'seller' });
    }
    dropDocs(s, (d) => d.onId === c.id && d.name.endsWith('押金退還證明'));
    for (const x of all.filter((o) => o !== c)) {
      Object.assign(x, { closedOn: null, endedBy: null, movedOut: null });
      log(s, x, '更正：取消結清');
    }
    Object.assign(c, { closedOn: null, endedBy: null, owedWhy: undefined, settledWith: undefined });
    renewals(s);
    log(s, c, '更正：取消結清，押金回到你手上');
  },

  /* 續約（#1471、#1553） */
  renew(s, a) {
    const c = get(s, a.id);
    if (renewalOf(s, c)) stop('已經有一份續約在辦了。');
    if (goingOf(s, c.units[0])) stop('已經在找下一位房客。要續約，請先不找下一位。');
    if (c.leavingOn && s.today <= c.to) stop('已經記了房客要搬走。要續約，請先取消那一筆。');
    s.cases.push({ id: a.newId, type: 'lease', units: c.units.slice(), stage: 'draft', who: c.who, email: c.email, renewOf: c.id, createdOn: s.today, notarized: false, log: [] });
    s.seq++;
    log(s, c, '開始辦續約');
  },
  renewTerms(s, a) {
    const c = get(s, a.id);
    const old = oldOf(s, c)!;
    checkRenewal(s, c, old, a.from, a.to);
    Object.assign(c, { from: a.from, to: a.to, rent: a.rent, deposit: a.deposit, email: a.email });
  },
  renewSigned(s, a) {
    const c = get(s, a.id);
    const old = oldOf(s, c)!;
    checkRenewal(s, c, old, c.from, c.to);
    Object.assign(c, { stage: 'signed', signedOn: s.today });
    doc(s, `${label(s, c.units)}續約租約`, 'case', c.id, termLines(c));
    log(s, c, '雙方都簽好了');
    if (addDays(old.to, 1) < c.from) old.gap = { from: addDays(old.to, 1), to: addDays(c.from, -1) };
    old.leavingOn = null;
    renewals(s);
  },
  /** 續約後押金變少：退差額。 */
  refundExcess(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '退還的日期');
    const list = depositsOf(s, c).filter((d) => d.held && isExcess(s, d));
    if (list.some((d) => d.at === 'agent')) stop('押金還在業者那裡，要先交回給你。');
    list.forEach((d) => s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}押金差額退還${c.who}`), in: 0, out: d.amount, amount: d.amount, cat: '押金', units: c.units.slice(), caseId: c.id, dep: d.id, move: 'tenant' }));
    log(s, c, `退還押金差額 ${R.money(sum(list))} 元`);
  },

  /* 起租前解除：雙方同意才算（#1554） */
  rescind(s, a) {
    const c = get(s, a.id);
    if (c.stage !== 'signed' || c.movedIn || s.today >= c.from) stop('租期已經開始，要走搬走的步驟。');
    if (a.comp > c.rent) stop(`補償最多一個月租金，也就是 ${R.money(c.rent)} 元。`);
    const held = depositState(s, c).held;
    if (a.payer === 'tenant' && a.comp > held) stop(held ? `房客給的補償從押金扣，押金只有 ${R.money(held)} 元。` : '還沒收押金，沒有錢可以扣補償。');
    c.rescind = { on: s.today, why: a.why, payer: a.payer, comp: a.comp, held, refund: a.payer === 'tenant' ? held - a.comp : held + a.comp, until: min(addDays(s.today, 7), addDays(c.from, -1)) };
    log(s, c, `請${c.who}同意解除租約`);
  },
  rescindDrop(s, a) {
    const c = get(s, a.id);
    c.rescind = null;
    log(s, c, a.by === 'tenant' ? `${c.who}不同意解除，租約照舊` : '收回解除，租約照舊');
  },
  rescindAgree(s, a) {
    const c = get(s, a.id);
    const r = c.rescind ?? stop('沒有在等同意的解除。');
    Object.assign(c, { rescindedOn: s.today, stage: 'rescinded', endedBy: '起租前解除' });
    if (r.payer === 'tenant' && r.comp) s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`${label(s, c.units)}解除租約，${c.who}給的補償`), in: r.comp, out: 0, cat: '補償', units: c.units.slice(), caseId: c.id });
    doc(s, `${label(s, c.units)}解除租約紀錄`, 'case', c.id, [`房客：${c.who}`, `原因：${r.why}`, `要退還：${R.money(r.refund)} 元`]);
    log(s, c, `${c.who}同意，租約解除`);
    if (!r.refund && !r.held) c.closedOn = s.today;
  },
  rescindRefund(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '退還的日期');
    const r = c.rescind;
    let back = r.payer === 'tenant' ? r.refund : r.held;
    for (const d of depositsOf(s, c).filter((x) => x.held)) {
      const out = Math.min(back, d.amount);
      back -= out;
      s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}押金退還${c.who}`), in: 0, out, amount: d.amount, cat: '押金', units: c.units.slice(), caseId: c.id, dep: d.id, move: 'tenant' });
    }
    if (r.payer === 'owner' && r.comp) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}解除租約，給${c.who}的補償`), in: 0, out: r.comp, cat: '補償', units: c.units.slice(), caseId: c.id });
    c.closedOn = s.today;
    log(s, c, `退還 ${R.money(r.refund)} 元，結清`);
  },

  /* 委託代管 */
  deliver(s, a) {
    const m = get(s, a.id, 'mandate');
    past(s, a.date, '收到的日期');
    const { net } = agentHolds(s, m);
    if (!net) stop('現在沒有代收的錢要交給你。');
    const list = agentEntries(s, m).filter((e: Entry) => !e.settledOn);
    list.forEach((e: Entry) => (e.settledOn = a.date));
    (m.delivered ??= []).push({ on: a.date, amount: net, ids: list.map((e: Entry) => e.id) });
    log(s, m, `收到${m.who}交來 ${R.money(net)} 元`);
  },
  undeliver(s, a) {
    const m = get(s, a.id, 'mandate');
    const last = m.delivered?.pop() ?? stop('沒有可以取消的紀錄。');
    deliveredEntries(s, last).forEach((e: Entry) => delete e.settledOn);
    log(s, m, `更正：取消收到 ${R.money(last.amount)} 元的紀錄`);
  },
  back(s, a) {
    const m = get(s, a.id, 'mandate');
    (m.back ??= {})[a.key] = s.today;
    if (a.key === 'notice') doc(s, `${label(s, m.units)}通知房客改付給你`, 'case', m.id, [`從 ${addDays(mandateEnd(m), 1)} 起，租金付給陳先生，報修找陳先生`, `${a.by ?? '你'}通知的`]);
    log(s, m, { docs: '收到契約與點交文件', keys: '收到鑰匙', deposit: `收到${m.who}交來的押金`, notice: `${a.by ?? '你'}通知房客改付給你` }[a.key as string]!);
  },
  unback(s, a) {
    const m = get(s, a.id, 'mandate');
    delete m.back[a.key];
    if (a.key === 'notice') dropDocs(s, (d) => d.onId === m.id && d.name.includes('通知房客'));
    log(s, m, '更正：取消剛才的交還紀錄');
  },
  /** 記錯業者交來押金：改回在業者手上。 */
  toAgent(s, a) {
    const d = R.deposits(s).find((x: Deposit) => x.id === a.dep);
    if (d?.at !== 'seller' || !s.entries.some((e: Entry) => e.dep === a.dep && e.move === 'seller')) stop('這筆押金不是從業者交來的。');
    s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`取消記錯的：${label(s, d.units)}押金，業者交回`), in: 0, out: 0, amount: d.amount, cat: '押金', units: d.units, caseId: d.caseId, dep: d.id, move: 'agent' });
  },
  unendMandate(s, a) {
    const m = get(s, a.id, 'mandate');
    if (mandateEnd(m) < s.today) stop('委託已經結束了。');
    m.lastDay = null;
    log(s, m, '更正：照原本的日子結束');
  },

  /* 賣掉 */
  sell(s, a) {
    allow(badDay.sell(s, a.date));
    asOf(s, a.date, () => {
      const r = R.apply(s, { type: 'arrange', kind: 'sale', units: s.units.map((u: any) => u.id), id: a.id });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
      s.seq++;
    });
    log(s, saleOf(s)!, `${onDay(s, a.date)}簽了買賣契約`);
  },
  transfer(s, a) {
    const block = transferBlock(s);
    if (block) stop(block.why);
    const day = a.date ?? s.today;
    allow(badDay.transfer(s, day));
    s.atSale = JSON.parse(JSON.stringify({ today: day, regs: s.regs, cases: s.cases, title: s.title, mark: s.mark, mortgageCleared: s.mortgageCleared && s.mortgageCleared <= day ? s.mortgageCleared : null }));
    asOf(s, day, () => {
      const r = R.apply(s, { type: 'transfer' });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
      doc(s, SOLD_DOC, 'case', saleOf(s)!.id, [`登記完成日：${day}`, '登記原因：買賣', '新的所有權人：買方']);
    });
    log(s, saleOf(s)!, `${onDay(s, day)}所有權移轉登記完成，房子是買方的了`);
  },
  unsell(s) {
    const c = saleOf(s) ?? stop('沒有買賣紀錄。');
    if (s.transfer) stop('已經過戶了。');
    s.cases = s.cases.filter((x: Case) => x !== c);
    dropDocs(s, (d) => d.onId === c.id);
  },
  untransfer(s) {
    allow(untransferBlock(s));
    s.transfer = null;
    s.atSale = null;
    dropDocs(s, (d) => d.name === SOLD_DOC);
    agentRents(s, s.today);
    renewals(s);
    log(s, saleOf(s)!, '更正：取消過戶紀錄');
  },
  unBuyer(s, a) {
    const d = R.deposits(s).find((x: Deposit) => x.id === a.dep);
    if (d?.at !== 'buyer') stop('這筆押金沒有交給買方。');
    s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`取消記錯的：${label(s, d.units)}押金交給買方`), in: d.amount, out: 0, amount: d.amount, cat: '押金', units: d.units, caseId: d.caseId, dep: d.id, move: 'seller' });
  },
  unnotify(s) {
    s.notified = null;
    dropDocs(s, (d) => d.name === '通知房客換房東');
  },
  unclear(s) {
    s.mortgageCleared = null;
    if (s.atSale) s.atSale.mortgageCleared = null;
  },
  /** 過戶後才搬走的人：只記搬走，不改過戶那天的結果（AssetRules 沒有這條路，說明的缺口 9）。 */
  vacated(s, a) {
    const x = R.useOf(s, a.unit);
    const r = s.regs.find((y: any) => y.id === x.regId) ?? stop('這裡沒有人要搬。');
    const day = a.date ?? s.today;
    allow(badDay.leaveUse(s, a.unit, day));
    const last = addDays(day, -1);
    if (r.kind === 'lend') r.leftOn = last;
    r.to = last;
    if (r.from > last) r.replaced = true;
    s.regs.push({ id: nid(s, 'r'), kind: 'empty', units: [a.unit], who: '', from: day, to: null, recordedOn: s.today });
    s.vacatedAfter = true;
  },

  /* 時間往前走：業者每月收租、續約起租那天接上、同意期限到了失效 */
  goto(s, a) {
    while (s.today < a.to) {
      s.today = addDays(s.today, 1);
      const day = s.today;
      if (s.transfer) continue;
      agentRents(s, day);
      if (a.auto && day < a.to)
        for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.movedIn && !x.movedOut && !x.closedOn && !agentOf(s, x)))
          for (const p of periodsOf(s, c).filter((q) => q.due === day && q.left)) MORE.rent(s, { id: c.id, period: p.key, date: day, amount: p.left });
      for (const c of s.cases) {
        if (c.rescind && !c.rescindedOn && c.rescind.until < day) {
          c.rescind = null;
          log(s, c, `${c.who}沒有在期限內同意解除，租約照舊`);
        }
        if (c.leaveAsk && c.leaveAsk.until < day) {
          c.leaveAsk = null;
          log(s, c, `${c.who}沒有在期限內同意，照原本的日子搬`);
        }
      }
      renewals(s);
    }
  },
};
/** 為什麼現在不能取消過戶。空字串是可以。 */
export function untransferBlock(s: State): string {
  const gone = R.deposits(s).filter((d: Deposit) => d.at === 'buyer');
  const taken = s.cases.filter((c: Case) => c.takenOver);
  if (taken.length) return cj(`買方已經接手${taken.map((c: Case) => label(s, c.units)).join('、')}的租約，不能再取消過戶。`);
  if (s.vacatedAfter) return '過戶之後已經記了有人搬走，不能再取消過戶。';
  return gone.length ? cj(`${gone.map((d: Deposit) => label(s, d.units)).join('、')}的押金已經交給買方。要取消過戶，先在下面更正押金那一筆。`) : '';
}
/** 更正一筆帳：加一筆反向的，再加一筆正確的，收據跟到正確的那筆（和 AssetRules 的 correct 相同，多了項目、日期與收付方向）。 */
function amend(s: State, e: Entry, right: Entry) {
  if (e.fix === 'reverse' || !live(s, e)) stop('這一筆更正過了。要再改，請更正後來那一筆。');
  past(s, right.date);
  if (['item', 'date', 'in', 'out', 'cat'].every((k) => e[k] === right[k]) && e.units.join() === right.units.join()) stop('和原本那一筆一樣，沒有東西要更正。');
  reverse(s, e);
  const id = nid(s, 'e');
  s.docs.forEach((d: any) => d.on === 'entry' && d.onId === e.id && (d.onId = id));
  s.entries.splice(s.entries.indexOf(e) + 2, 0, { ...right, id, item: `${right.item.replace(/（更正後）$/, '')}（更正後）`, fix: 'right', group: e.group });
}
/** 代管中到期的租金，業者收到就記；屋主不用做事。
 *  代管費跟著代收的租金扣：有代收到租金的月份扣一次，沒有房客的月份不扣。 */
function agentRents(s: State, day: string) {
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.movedIn && !x.movedOut && !x.closedOn)) {
    const m = agentOf(s, c);
    if (!m) continue;
    for (const p of periodsOf(s, c).filter((q) => q.due >= m.from && q.due <= day && q.left > 0)) {
      s.entries.push({ id: nid(s, 'e'), date: day, item: cj(`${label(s, c.units)}租金，${p.from.slice(0, 7)}，${m.who}代收`), in: p.left, out: 0, cat: '租金', units: c.units.slice(), caseId: c.id, period: p.key, rentOf: p.from.slice(0, 7), by: 'agent', mandateId: m.id });
      const month = p.due.slice(0, 7);
      if (!s.entries.some((e: Entry) => e.mandateId === m.id && e.feeOf === month && live(s, e))) s.entries.push({ id: nid(s, 'e'), date: day, item: cj(`${label(s, m.units)}代管費，${month}`), in: 0, out: m.fee, cat: '代管費', units: m.units.slice(), caseId: m.id, feeOf: month, by: 'agent', mandateId: m.id });
    }
  }
}
/** 還沒收齊的租金合計，連同還沒結束的上一份。 */
export const owedAtEnd = (s: State, c: Case) => bundleOf(s, c).flatMap((x) => dueAll(s, x)).reduce((t, p) => t + p.left, 0);
/** 租金這一筆現在能不能改。過戶之後、結清之後才補記的，記錯了仍能改；之前記的不行。 */
export const canFix = (s: State, e: Entry): boolean => (s.transfer ? e.late === 'sold' : !(e.period && caseOf(s, e.caseId)?.closedOn) || !!e.late);
export const termLines = (c: Case) => [`房客：${c.who}`, `租期：${c.from} 到 ${c.to}`, `每月租金：${R.money(c.rent)} 元`, `押金：${c.deposit ? `${R.money(c.deposit)} 元` : '不收'}`];

function checkRenewal(s: State, c: Case, old: Case, from: string, to: string) {
  if (from <= old.to) stop(`上一份租到 ${old.to}，續約最早從 ${addDays(old.to, 1)} 開始。`);
  if (to < from) stop('結束日要在開始日之後。');
  // 到期後才補簽：起租日最晚是送簽當天加 31 天（#1553）
  if (s.today > old.to && from > addDays(s.today, 31)) stop(`租約已經過期，續約最晚要從 ${addDays(s.today, 31)} 開始。`);
  const hit = s.cases.find((o: Case) => o !== c && o !== old && o.type === 'lease' && o.stage === 'signed' && !o.closedOn && share(o.units, c.units) && from <= o.to && o.from <= to);
  if (hit) stop(`和${hit.who}的租約重疊。`);
}
/** 新約起租那天，房客就照新約住。上一份還有租金沒收時先不結束，押金也留在上一份；收齊了才結束、押金轉過去（#1557、#1558）。 */
function renewals(s: State) {
  if (s.transfer) return;
  // 一份接一份續約時，先處理最早的那一份（案件依建立的先後排）
  for (const c of s.cases.filter((x: Case) => x.renewOf && x.stage === 'signed' && x.from <= s.today && !x.rescind && !x.rescindedOn && !x.closedOn && !oldOf(s, x)!.closedOn)) {
    const old = oldOf(s, c)!;
    if (!c.movedIn) {
      c.movedIn = c.from;
      log(s, c, '續約開始');
      if (dueOf(s, old).length) log(s, old, '續約開始了。這一份還有租金沒收，先不結束，押金也留在這裡');
    }
    if (bundleOf(s, old).some((x) => dueOf(s, x).length)) continue;
    const deps = depositsOf(s, old).filter((d) => d.held);
    let want = c.deposit;
    for (const d of deps) {
      const base = { date: c.from, cat: '押金', units: c.units.slice(), fromRenewal: true };
      s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}押金轉到續約`), in: 0, out: d.amount, amount: d.amount, caseId: old.id, dep: d.id, move: 'renewal' });
      const keep = Math.min(want, d.amount);
      want -= keep;
      for (const [amount, excess] of [[keep, false], [d.amount - keep, true]] as const) if (amount) s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}押金，從上一份轉來${excess ? '，要退的差額' : ''}`), in: amount, out: 0, caseId: c.id, dep: nid(s, 'p'), holder: d.at, heldBy: keeperOf(s, d)?.id, excess });
    }
    Object.assign(old, { closedOn: c.from, movedOut: addDays(c.from, -1), endedBy: '續約' });
    log(s, old, '租金收齊，續約也開始了，這一份結束');
    if (deps.length) log(s, c, `押金 ${R.money(sum(deps))} 元從上一份轉過來`);
  }
}

const LOG: Record<string, (s: State, c: Case, a: any) => string> = {
  arrange: (s, c) => (c.type === 'lease' ? '開始找房客' : '開始找業者'),
  sendSign: (_, c) => `你簽名，寄給${c.who}`,
  signed: () => '雙方都簽好了',
  endMandate: (s, c, a) => `記下委託做到 ${a.lastDay}`,
};
/** 做一個動作。擋下時 state 不變，blocked 是給人看的原因。 */
export function act(state: State, a: any): { state: State; blocked: string } {
  const own = MORE[a.type];
  if (!own) {
    // 共有人同意不夠時不能送簽：租約、續約、委託契約都一樣
    const gap = a.type === 'sendSign' && !state.transfer && caseOf(state, a.id) ? consentGap(state, caseOf(state, a.id)) : '';
    if (gap) return { state, blocked: cj(gap) };
    const r = R.apply(state, a);
    if (r.blocked) return { state, blocked: cj(r.blocked) };
    const s = r.state;
    if (a.type === 'arrange') s.seq++; // 編號用掉了，下一件才不會拿到同一個
    const c = caseOf(s, a.id) ?? (a.type === 'arrange' ? s.cases.at(-1) : undefined);
    if (c && LOG[a.type]) log(s, c, LOG[a.type](s, c, a));
    if (a.type === 'signed') s.docs.at(-1).info = c.type === 'lease' ? termLines(c) : [`業者：${c.who}`, `期間：${c.from} 到 ${c.to}`, `每月代管費：${R.money(c.fee)} 元`, `做什麼：${c.duties}`];
    if (a.type === 'notify') doc(s, '通知房客換房東', 'case', saleOf(s)!.id, [`通知日期：${s.today}`]);
    return { state: s, blocked: '' };
  }
  if (state.transfer && !AFTER_SALE.includes(a.type)) return { state, blocked: '房子已經賣掉，這裡只能看。' };
  const s = JSON.parse(JSON.stringify(state));
  try {
    own(s, a);
    return { state: s, blocked: '' };
  } catch (e) {
    if (e instanceof Stop) return { state, blocked: cj(e.message) };
    throw e;
  }
}
