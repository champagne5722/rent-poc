// 屋主流程的規則。現況（誰在用、誰在管、押金在哪、剩多少）一律問 asset-lifecycle 的 AssetRules，不重寫。
// 這裡只補「規格寫了、AssetRules 沒有」的動作，每一段註明出處。純函式：不碰畫面、不讀時鐘。
import { AssetRules as R } from './rules';
import { isBrought, isOwnPrice } from './book';
import { REVERT_OF, UNDOABLE, without, type Past } from './history';
import { asksOf, lastAsk, waitOf, type AskKind, type Confirm } from './confirms';
import { HOLD, consentGap, consentsOf, markGap, mineOf, nextTitle, others, pendingConsent, rowKey, seizedWhy, seizureOf, shareText, shared, titleNo, titleOf, type Consent, type Owner, type Title } from './title-rules';
import { creditOf, planOf, settledOver, splitsOf } from './money-rules';

/* R.useOf 這些是規則函式，不是 React Hook */
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks */
export { R };
export * from './title-rules';
export * from './confirms';
export * from './book';
export * from './money-rules';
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
/** 這份合約現在由哪一家業者經手。沒有就是屋主自己。委託範圍固定是收租、修繕、點交，範圍外的（簽約、續約、押金）仍由屋主做（#1584「誰能做什麼」）。 */
export const agentOf = (s: State, c: Case): Case | undefined => mandateNow(s, c.units[0]);

/* ---------- 每月租金：到期未收才列「要收」，不進合計（#1587） ---------- */
/* ---------- 沒有期限的合約（民法第 422 條、第 451 條） ---------- */
/** 現在是沒有期限的合約：本來就沒寫到哪天，或到期後繼續住、屋主自己又收了之後的租金。 */
export const endless = (s: State, c: Case): boolean => c.type === 'lease' && c.stage === 'signed' && !c.movedOut && !c.closedOn && !R.nextOf(s, c) && R.tenancyEnd(s, c) === FOREVER;
/** 沒有期限的合約，不管有沒有已經說好哪天結束。收回要有理由，看這裡。 */
export const openEnded = (s: State, c: Case): boolean => endless(s, c) || (!!c.leaveDate && (c.to === FOREVER || c.leaveDate > c.to));
/** 租期滿了、對方還住著，屋主還沒表態，也沒收過期滿後的租金。民法第 451 條只寫「不即表示反對」，沒有寫幾天，所以不替屋主下結論。 */
export const staying = (s: State, c: Case): boolean => c.type === 'lease' && c.stage === 'signed' && !!c.movedIn && !c.movedOut && !c.closedOn && !c.leaveDate && s.today > c.to && !R.nextOf(s, c) && !R.against(c) && !R.agreed(s, c);
/** 租期，一句話。沒有期限的不寫日子。 */
export const termText = (c: Case): string => (c.to === FOREVER ? `${c.from} 起，沒有期限` : `${c.from} 到 ${c.to}`);
/** 到哪天為止，接在「租給誰，」後面。 */
export const endText = (to: string): string => (to === FOREVER ? '沒有期限' : `到 ${to}`);
/** 沒有期限的合約，屋主要收回得有的理由（土地法第 100 條，和租賃住宅條例第 10 條取嚴的）。 */
export const REASONS = [
  { value: 'self', label: '自己要住', note: '要真的有需要，也要拿得出證明' },
  { value: 'rebuild', label: '房子要拆掉重建', note: '要三個月前通知' },
  { value: 'owed', label: '逾期的租金：用押金抵了之後，還欠兩個月以上', note: '要先寫明期限催過，對方還是沒付' },
  { value: 'sublet', label: '沒有經過你同意，把房子轉租給別人' },
  { value: 'illegal', label: '拿房子做違法的事' },
  { value: 'breach', label: '違反合約上寫的事' },
  { value: 'damage', label: '弄壞房子或設備，又不修也不賠' },
] as const;
const lastOfMonth = (d: string) => addDays(addMonths(`${d.slice(0, 7)}-01`, 1), -1);
/** 屋主收回最早哪一天：至少一個月前通知，而且落在月底；重建要三個月前。 */
export const earliestEnd = (s: State, reason = ''): string => {
  const d = addMonths(s.today, reason === 'rebuild' ? 3 : 1);
  return lastOfMonth(d);
};
export interface Period {
  key: string;
  from: string;
  to: string;
  due: string;
  amount: number;
  paid: number;
  /** 屋主說好不收的。 */
  waived: number;
  left: number;
  /** 原本的租期滿了之後的。屋主還沒決定以前，不當作逾期的租金。 */
  after: boolean;
}
const live = (s: State, e: Entry) => !R.voided(s, e);
export function periodsOf(s: State, c: Case): Period[] {
  const out: Period[] = [];
  if (!c.from || c.stage !== 'signed') return out;
  const cut = (from: string, end: string, tag: string, after = false, paidOnly = false) => {
    for (let i = 0; ; i++) {
      const a = addMonths(from, i);
      // 沒有期限的，只列到今天之後的下一期
      if (a > end || (end === FOREVER && i && a > addMonths(s.today, 1))) return;
      const full = addDays(addMonths(from, i + 1), -1);
      const to = min(full, end);
      if (c.recordFrom && a < c.recordFrom) continue;
      const [y, m] = a.split('-').map(Number);
      // 不足一個月依日數比例（ADR-0050 決議 5）
      const amount = to === full ? c.rent : Math.round((c.rent * (daysBetween(a, to) + 1)) / monthDays(y, m));
      const key = tag + a;
      const paid = s.entries.filter((e: Entry) => e.caseId === c.id && e.period === key && live(s, e)).reduce((t: number, e: Entry) => t + e.in - e.out, 0);
      if (paidOnly && paid <= 0) continue;
      const waived = c.waived?.[key] ?? 0;
      out.push({ key, from: a, to, due: a, amount, paid, waived, left: amount - waived - paid, after });
    }
  };
  cut(c.from, c.movedOut ? min(c.movedOut, c.to) : c.to, '');
  // 到期後才補簽續約：中間那段照舊約的租金補上應收（#1553）
  if (R.nextOf(s, c)) {
    if (c.gap) cut(c.gap.from, c.gap.to, 'gap-');
  }
  // 到期後續住：金額先照原本的租金算（民法第 451 條）。算租金還是沒搬走的賠償，看屋主怎麼收
  // 有反對的不再列應收；業者已經代收的那幾期照樣列著，搬走時才能照天數退
  else if (c.to !== FOREVER && c.movedIn && (c.movedOut ? c.movedOut > c.to : s.today > c.to)) cut(addDays(c.to, 1), c.movedOut ?? FOREVER, 'gap-', true, R.against(c));
  return out;
}
export const dueOf = (s: State, c: Case) => (c.closedOn || !c.movedIn ? [] : dueAll(s, c));
/** 已經到期、還沒收齊的，結清了也算得出來。過戶之後才到期的歸買方，不算在內。 */
export const dueAll = (s: State, c: Case): Period[] => (c.movedIn ? periodsOf(s, c).filter((p) => p.due <= lastDue(s) && p.left > 0 && !gone(c, p.due) && !pending(s, c, p)) : []);
/** 期滿之後的這一期，屋主還沒決定要不要續租：不算逾期的租金，也不能順手記成收租。 */
export const pending = (s: State, c: Case, p: Period): boolean => p.after && !c.refusedOn && staying(s, c);
/** 屋主自己能收的、期滿之後的那幾期。收以前要先選是租金還是賠償。 */
export const afterDue = (s: State, c: Case): Period[] => {
  const m = agentOf(s, c);
  return staying(s, c) ? periodsOf(s, c).filter((p) => p.after && p.due <= lastDue(s) && p.left > 0 && (!m || p.due < m.from)) : [];
};
/** 期滿之後的錢，屋主沒有同意續租以前，不寫成租金。 */
export const payWord = (s: State, c: Case, p: { key: string }): string => (p.key.startsWith('gap-') && !R.nextOf(s, c) && !R.agreed(s, c) ? '租期滿後的錢' : '租金');
/** 搬走點交已經送出、等承租人確認：那天之後才到期的，先不催、業者也不代收。 */
const gone = (c: Case, due: string) => (waitOf(c, 'out')?.day ?? FOREVER) <= due;
/** 屋主的應收算到哪一天為止。 */
export const lastDue = (s: State): string => (s.transfer ? min(s.transfer.date, s.today) : s.today);
/** 屋主自己要收的：業者只收委託開始之後到期的，之前欠的仍由屋主收（#1584「誰能做什麼」）。 */
export const mineDue = (s: State, c: Case): Period[] => {
  const m = agentOf(s, c);
  return dueAll(s, c).filter((p) => !m || p.due < m.from);
};
/** 過了要付的日子還沒付的，才叫欠。今天才到期的不算。 */
export const lateOf = <T extends { due: string }>(s: State, list: T[]): T[] => list.filter((p) => p.due < s.today);
export const nextDue = (s: State, c: Case) => periodsOf(s, c).find((p) => p.due > s.today && p.left > 0);

/* ---------- 押金 ---------- */
export interface Deposit {
  id: string;
  caseId: string;
  units: string[];
  amount: number;
  at: 'agent' | 'seller' | 'buyer' | 'tenant' | 'renewal' | 'offset';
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
  // 上一份還逾期的租金時，押金先留在上一份（#1558），還沒轉過來，不是少收
  const before = bundleOf(s, c).filter((x) => x !== c);
  return {
    held: sum(held),
    /** 還留在上一份合約的押金。 */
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
/** 同一份合約、同一個人保管的押金合成一列（續約後補收過差額的會有兩筆）。 */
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
export const holderName = (s: State, d: Deposit) => (d.at === 'agent' ? (keeperOf(s, d)?.who ?? '代管業者') : d.at === 'seller' ? '你' : d.at === 'buyer' ? '買方' : d.at === 'renewal' ? '轉到續約' : d.at === 'offset' ? '拿去抵租金了' : '已退還承租人');

/* ---------- 一件出租走到哪一步 ---------- */
export type Step = 'finding' | 'draft' | 'signing' | 'deposit' | 'waiting' | 'blocked' | 'handover' | 'checkin' | 'rescinding' | 'refund' | 'living' | 'owing' | 'settle' | 'closed';
/** 這份合約的續約已經開始了：承租人照續約住著，上一份只剩欠的租金還沒收。 */
export const startedNext = (s: State, c: Case): Case | undefined => s.cases.find((x: Case) => x.renewOf === c.id && !x.rescindedOn && x.movedIn && x.movedIn <= s.today);
/** 同一位承租人現在照哪一份住：一路接到最後一份已經開始的續約。 */
export const currentOf = (s: State, c: Case): Case => {
  const n = startedNext(s, c);
  return n ? currentOf(s, n) : c;
};
/** 還沒結束的上一份，連同這一份。押金和逾期的租金都還在上一份時，搬走要一起結清。 */
export function bundleOf(s: State, c: Case): Case[] {
  if (c.closedOn) return [...(c.settledWith ?? []).map((id: string) => caseOf(s, id)), c];
  const old = oldOf(s, c);
  return c.movedIn && old && !old.closedOn && !old.pursue ? [...bundleOf(s, old), c] : [c];
}
/** 承租人還住著（或續約住著）、屋主還沒收到的租金。每一頁的待辦都問這裡。搬走之後併在結清那一件。 */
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
  if (waitOf(c, 'in')) return 'checkin';
  if (depositState(s, c).short) return 'deposit';
  if (s.today < c.from) return 'waiting';
  return insideOf(s, c) ? 'blocked' : 'handover';
}
/** 這幾個單位裡面還住著的人（前一位承租人、借用的人），沒搬走新承租人就不能入住。 */
export function insideOf(s: State, c: Case): { who: string; caseId?: string; unit: string } | undefined {
  for (const u of c.units) {
    const x = R.useOf(s, u);
    if ((x.kind === 'leased' || x.kind === 'overdue') && !caseOf(s, x.caseId).movedOut) return { who: x.who, caseId: x.caseId, unit: u };
    if (x.kind === 'lend' || x.kind === 'lendLate') return { who: x.who, unit: u };
  }
}
const MY_STEPS: readonly Step[] = ['finding', 'draft', 'deposit', 'handover', 'blocked', 'refund', 'settle'];
/** 等承租人確認的這一件，輪到屋主嗎：沒有 Email 要當面或用紙本、對方寫了不同意、連結過期了。業者經手的由業者處理。 */
export const askTurn = (s: State, x: Confirm): boolean => !x.by && (!x.sent || objected(x) || s.today > x.until);
/** 承租人寫了不同意，之後還沒有修正或確認。 */
export const objected = (x: Confirm) => x.state === 'wait' && x.notes.at(-1)?.who === 'tenant';
/** 輪到屋主做；其他是等對方或等日子。 */
export function myTurn(s: State, c: Case): boolean {
  const step = stepOf(s, c);
  const x = waitOf(c);
  if (['checkin', 'rescinding', 'signing'].includes(step)) return x ? askTurn(s, x) : step === 'signing' && !!c.byPaper;
  return MY_STEPS.includes(step);
}
/** 這個單位正在辦、承租人還沒入住的出租（續約另外算）。 */
export const goingOf = (s: State, u: string): Case | undefined => s.cases.find((c: Case) => c.type === 'lease' && !c.renewOf && !c.movedIn && !c.closedOn && !c.rescindedOn && c.units.includes(u));

/* ---------- 委託代管：代收的錢、結束後的交還清單（#1584、#1587） ---------- */
export const agentEntries = (s: State, m: Case) => s.entries.filter((e: Entry) => e.mandateId === m.id && live(s, e));
/** 業者代收、還沒交給屋主的錢：代收的租金，減掉業者自己記的代管費。業者沒有記，就不減（#1587、#1621）。 */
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
    periods: [...where].map(([unit, of]) => `${unit} ${of.join('、')}`).join('，'),
    /** 怎麼算的，一句話。 */
    how: `${rents.length ? `代收 ${rents.length} 期租金 ${R.money(rent)} 元` : '沒有新的代收租金'}，${fees.length ? `業者記了代管費 ${R.money(fee)} 元` : '業者還沒記代管費'}`,
    lines: list.map((e) => `${e.date}，${e.item}，${e.in ? '代收' : '業者記的'} ${R.money(e.in || e.out)} 元`),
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
    { key: 'money', title: '代收的租金', done: !agentEntries(s, m).some((e: Entry) => !e.settledOn), note: agentEntries(s, m).some((e: Entry) => !e.settledOn) ? `${how}，${net >= 0 ? `要交給你 ${R.money(net)} 元` : `你要補給${m.who} ${R.money(-net)} 元`}` : '都交給你了' },
    ...(deps.length || back.deposit ? [{ key: 'deposit', title: '押金', done: !deps.length, note: deps.length ? `${m.who}要交給你 ${R.money(sum(deps))} 元` : `${back.deposit} 交給你了`, deps }] : []),
    { key: 'docs', title: '合約與點交文件', done: !!back.docs, note: back.docs ? `${back.docs} 收到` : '' },
    { key: 'keys', title: '鑰匙', done: !!back.keys, note: back.keys ? `${back.keys} 收到` : '' },
    // 過戶之後，承租人改付給買方，由賣房那一頁通知
    ...((living.length && !s.transfer) || back.notice
      ? [{ key: 'notice', title: '通知承租人改付給你', done: !!back.notice, waiting: !back.notice && s.today < ownTurn, note: back.notice ? `${back.notice} 已通知` : s.today < ownTurn ? `由${m.who}通知。${ownTurn} 還沒通知，再由你通知` : `${m.who}還沒通知，請你通知${living.map((c: Case) => c.who).join('、')}` }]
      : []),
  ] as { key: string; title: string; done: boolean; note: string; waiting?: boolean; deps?: Deposit[] }[];
}
export function mandateStep(s: State, m: Case): MandateStep {
  if (m.stage === 'recruit') return 'finding';
  if (m.stage !== 'signed') return m.stage;
  if (s.today < m.from) return 'waiting';
  // 過戶不會讓委託管理合約自動結束；代管的對象換人由 AssetRules 判斷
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
    rent: got((e) => e.settle && !!e.period && !e.what),
    fix: got((e) => e.what === 'fix'),
    comp: got((e) => e.what === 'comp'),
  };
}

/* ---------- 補記過去的日期：合不合理 ---------- */
const FOREVER = '9999-12-31';
/** 借用沒有定日期時，迄日記成 FOREVER（AssetRules 的「沒有結束日」）。畫面上不會出現這個日子。 */
export const NO_END = FOREVER;
/** 現在做這件事會被擋下的原因。空字串是可以。按鈕先問這裡，做不到就先說明。 */
export const whyNot = (s: State, action: { type: string; [key: string]: unknown }): string => {
  const revert = revertOf(action);
  return revert ? guardOf(s, action, revert) : act(s, action).blocked;
};
const notYet = (s: State, d: string) => (!isDate(d) ? '日期還沒填。' : d > s.today ? `今天是 ${s.today}，還沒到這一天。請填真的發生的日期。` : '');
/** 借到哪天，一句話。 */
export const untilText = (to: string) => (to === FOREVER ? '沒有定到哪天' : `到 ${to}`);
/** 每一種日期填得對不對。空字串是可以；畫面和動作問同一份。 */
export const badDay = {
  moveIn(s: State, c: Case, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    if (d < c.from) return `租期 ${c.from} 才開始，入住不能更早。`;
    if (d < c.signedOn) return `合約 ${c.signedOn} 才簽好，入住不能更早。`;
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
    // 已經多收的租金不擋，結清時照天數退（民法第 454 條、第 179 條）
    return '';
  },
  /** 押金交給買方：從簽買賣合約那天起都可能（從價金裡扣抵）。 */
  toBuyer(s: State, d: string): string {
    const sale = saleOf(s);
    return notYet(s, d) || (sale && d < sale.signedOn ? `買賣合約 ${sale.signedOn} 才簽，不能更早。` : '');
  },
  /** 交屋日：得比登記完成日早或晚，不能是以後。 */
  handover(s: State, d: string): string {
    const sale = saleOf(s);
    if (d && d > s.today) return `今天是 ${s.today}，還沒到這一天。還沒交屋就先空著，之後再補。`;
    return d && sale && d < sale.signedOn ? `買賣合約 ${sale.signedOn} 才簽，交屋不能更早。` : '';
  },
  /** 自己住、借用的人搬走。過戶之後才搬的，不能早於過戶那天。 */
  leaveUse(s: State, unit: string, d: string): string {
    const no = notYet(s, d);
    if (no) return no;
    const r = s.regs.find((x: any) => x.id === R.useOf(s, unit).regId);
    if (r && d < r.from) return `${r.from} 才${r.kind === 'self' ? '開始自己住' : `借給${r.who}`}，搬走不能更早。`;
    return s.transfer && d < s.transfer.date ? `${s.transfer.date} 就過戶了，這裡只記過戶之後的搬走。` : '';
  },
  /** 退押金、結清：承租人搬走以後才會發生。 */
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
    if (sale && d < sale.signedOn) return `買賣合約 ${sale.signedOn} 才簽，過戶不能更早。`;
    // 過戶之後才發生的事不會是賣方的：有比過戶日晚的紀錄，就是其中一個日期記錯了
    const after: [string, string][] = [];
    for (const c of s.cases.filter((x: Case) => x.type !== 'sale' && x.stage === 'signed')) {
      const where = label(s, c.units);
      after.push([c.signedOn, `${where}和${c.who}簽約`]);
      if (c.type !== 'lease') continue;
      const wait = waitOf(c, 'in', 'out');
      if (wait) after.push([wait.day!, `${where}${c.who}${wait.kind === 'in' ? '入住' : '搬走'}點交，等對方確認`]);
      if (c.movedIn) after.push([c.movedIn, `${where}${c.who}入住`]);
      if (c.movedOut && c.endedBy !== '續約') after.push([c.movedOut, `${where}${c.who}搬走`]);
      for (const p of periodsOf(s, c)) if (p.paid) after.push([p.due, `${where}${s.entries.some((e: Entry) => e.caseId === c.id && e.period === p.key && e.by === 'agent') ? '業者代收' : '收'}了 ${p.from.slice(0, 7)} 的租金`]);
    }
    if (s.title) after.push([s.title.printedOn, '謄本上的所有權人還是你']);
    for (const r of s.regs.filter((x: any) => !x.replaced)) after.push([r.from, `${label(s, r.units)}${r.kind === 'empty' ? '搬空' : r.kind === 'self' ? '自己住' : `借給${r.who}`}`]);
    const hit = after.filter(([day]) => day > d).sort((a, b) => (a[0] < b[0] ? 1 : -1))[0];
    return hit ? `${hit[0]} 還記了「${hit[1]}」，過戶不能比它早。真的更早過戶，要先修正那一筆。` : '';
  },
};
/** 不能記過戶的原因。過戶是已經發生的事，沒辦完的事只列出來、不擋（#1584「沒有交還完，不擋換手」）；只有查封會擋。 */
export function transferBlock(s: State): string {
  // 土地登記規則第 141 條：查封登記沒有塗銷以前，地政機關暫停辦買賣、贈與這類新登記。已經登記完成的，看新謄本
  return seizureOf(s) && !s.doneCopy ? '房子有查封登記。查封塗銷前，地政機關不辦買賣或贈與過戶。已經塗銷或已經完成登記的，請上傳新謄本。' : '';
}
/** 過戶時還沒簽完的合約：過戶之後停在原處，由買方重新簽。 */
export const unsigned = (s: State): Case[] => s.cases.filter((c: Case) => c.type !== 'sale' && !c.closedOn && !c.rescindedOn && c.stage !== 'signed');
/** 過戶前一刻的樣子。過戶那天先記好的搬空、搬走、塗銷都算在內；過戶之後才記的不算。 */
export const beforeSale = (s: State): State => (s.transfer ? { ...s, ...s.atSale, transfer: null, atSale: null } : s);

/* ---------- 賣掉 ---------- */
const NOTICE_DOC = '通知承租人換出租人';
const tenantKey = (c: Case) => `${c.units.join()} ${c.who}`;
/** 賣掉之後由買方當出租人的合約：已經住著、跟著房子走的，和買方同意承接的。買方還沒決定、不承接的，和還在等承租人確認搬走的都不算。 */
export const newLandlord = (s: State): Case[] => s.cases.filter((c: Case) => c.type === 'lease' && !c.refusedOn && !waitOf(c, 'in', 'out', 'rescind') && (R.leaseOutcome(s, c).key === 'follow' || (c.takenOver && R.leaseOutcome(s, c).key !== 'over')));
/** 其中還沒通知的。 */
export const toNotify = (s: State): Case[] => newLandlord(s).filter((c, i, all) => !(s.notifiedTo ?? []).includes(tenantKey(c)) && all.findIndex((x) => tenantKey(x) === tenantKey(c)) === i);
export function saleTodos(s: State): { id: string; text: string; note: string; done: boolean }[] {
  const sale = saleOf(s);
  // 還沒簽買賣合約時先看一遍：規則相同，只是假設今天就賣
  const at = sale ? s : { ...s, cases: [...s.cases, { id: 'preview', type: 'sale', units: s.units.map((u: any) => u.id), stage: 'signed', who: '買方' }] };
  const strip = (t: string) => cj(t.replace(/陳先生/g, '你').replace('你你', '你'));
  const list = R.todos(at).map((t: any) => {
    const [text, note] = strip(t.text).replace(/）$/, '').split('（');
    const n = note ?? '';
    return { id: t.id, text: text.replace('委託管理合約', '委託'), note: t.id === 'mortgage' ? '在地政事務所辦' : n.replace(/整[棟間]委託管理，/, '').replace('委託管理，', '，'), done: t.done };
  });
  const agents: Deposit[] = R.deposits(s).filter((d: Deposit) => d.at === 'agent' && !(caseOf(s, d.caseId)?.closedOn));
  agents.forEach((d) => list.push({ id: `back-${d.id}`, text: cj(`${label(s, d.units)}押金從業者拿回來`), note: `${R.money(d.amount)} 元在${holderName(s, d)}。過戶之後，也得由業者直接交給買方`, done: false }));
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
  s.entries.splice(s.entries.indexOf(e) + 1, 0, { ...e, id: nid(s, 'e'), item: `抵掉記錯的：${e.item}`, in: e.out, out: e.in, dep: undefined, move: undefined, fix: 'reverse', fixes: e.id });
}
/** 房子過戶後，賣方還能做的事（AssetRules 的清單，加上 #1584：已還屋、錢還沒結清的仍由舊持有人結算）。 */
const AFTER_SALE = ['rent', 'fixRent', 'goto', 'deliver', 'undeliver', 'back', 'unback', 'toAgent', 'settle', 'fixSettle', 'rescindRefund', 'resend', 'opened', 'confirm', 'object', 'note', 'withdraw', 'gave', 'vacated', 'untransfer', 'unendMandate', 'unBuyer', 'notify', 'unnotify', 'unclear', 'fixEntry', 'voidEntry', 'notSame', 'takeBack', 'handover', 'proof', 'split', 'creditToBuyer', 'refuse', 'unrefuse', 'saleShare', 'waive', 'offset', 'pursue', 'remind'];
/** 過戶以前就送出的點交，對方不同意時仍能修正重寄。過戶以後不能送新的。 */
const sentBefore = (s: State, a: any) => a.type === 'handSend' && a.again && !!waitOf(caseOf(s, a.id) ?? {}, a.kind);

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
    // 查封中的房子已經登記給買方了：記過戶用的證明，登記內容等記了過戶才換人
    if (a.change === 'sold') {
      s.doneCopy = { file: s.recheck.file, on: s.recheck.gotOn };
      s.recheck = null;
      doc(s, '登記謄本', 'asset', undefined, [`檔案：${s.doneCopy.file}`, `謄本日期：${s.doneCopy.on}`, '上面的所有權人是買方']);
      return;
    }
    const now = nextTitle(s, a.change ?? 'same');
    (s.titles ??= []).push({ ...s.title, limitsText: R.limits(s) });
    s.title = now;
    s.recheck = null;
    if (!now.limits.some((x) => x.kind === 'mortgage')) s.mortgageCleared = null;
    if (!now.limits.some((x) => x.kind === 'seizure')) s.court = null;
    doc(s, '登記謄本', 'asset', undefined, [`檔案：${now.file}`, `謄本日期：${now.printedOn}`, '換上的新謄本']);
    doc(s, '核對結果', 'asset', undefined, checkLines(s));
  },

  /* 查封中，法院准許出租或處分的文件：平台核對過，才能繼續簽（強制執行法第 78 條） */
  court(s, a) {
    if (!seizureOf(s)) stop('這間房子沒有查封。');
    s.court = { file: a.file, on: s.today, stage: 'review' };
  },
  courtOk(s) {
    if (s.court?.stage !== 'review') stop('現在沒有法院文件在核對。');
    s.court.stage = 'ok';
    doc(s, '法院准許的文件', 'asset', undefined, [`檔案：${s.court.file}`, '平台核對過']);
  },
  uncourt(s) {
    if (s.court?.stage !== 'review') stop('只有核對中的文件能收回。');
    s.court = null;
  },
  /* 共有的房子賣掉整間：誰同意、哪天書面通知其他人。只記錄，不擋過戶（土地法第 34 條之 1） */
  saleShare(s, a) {
    if (!shared(s)) stop('這間房子只有你一個人的。');
    const known = others(s).map(rowKey);
    const rows = a.rows ?? s.saleShare?.rows ?? [];
    if (rows.some((x: string) => !known.includes(x))) stop('請選哪幾位共有人同意。');
    if (a.notice) past(s, a.notice, '通知的日期');
    s.saleShare = { ...s.saleShare, rows, ...(a.file ? { file: a.file } : {}), ...('notice' in a ? { notice: a.notice || undefined } : {}) };
    if (a.file) doc(s, '共有人同意出售的文件', 'asset', undefined, [`檔案：${a.file}`, `同意的共有人：${rows.map(ownerOnly).join('、')}`]);
    if (a.notice) doc(s, '通知其他共有人要賣掉整間', 'asset', undefined, [`通知日期：${a.notice}`, ...(a.noticeFile ? [`檔案：${a.noticeFile}`] : [])]);
  },

  /* 共有人同意書：一件合約一份，平台核對過才算（ADR-0031 決議 8） */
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

  /* 誰在用：登記與修正（#1586 使用紀錄：只增不改，換登記時舊的填結束日） */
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
    if (a.kind === 'empty' && saleOf(s)) log(s, saleOf(s)!, `${onDay(s, from)}${label(s, [a.unit])}搬空`);
    if (a.file) doc(s, `${label(s, [a.unit])}借用合約`, 'reg', id, [`檔案：${a.file}`, `借給：${a.who}`, `期間：${s.today} ${a.to === FOREVER ? '起，沒有定日期' : `到 ${a.to}`}`]);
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
    Object.assign(get(s, a.id, c.type), { email: a.email || '', ...(c.type === 'lease' ? { early: a.early, notarized: a.notarized === 'yes' } : {}) });
  },
  pullBack(s, a) {
    const c = caseOf(s, a.id);
    if (c?.stage !== 'signing') stop('現在沒有在等簽名。');
    c.stage = 'draft';
    endAsk(s, c, ['sign'], '合約收回來了');
    log(s, c, c.byPaper ? '不簽這一份紙本了，回到修改' : `把寄給${c.who}的文件收回來`);
    c.byPaper = false;
  },
  /** 上傳簽好的紙本合約，再請對方按連結確認是他簽的（ADR-0032 決議 2 到 5）。連結由屋主自己交給對方。 */
  scan(s, a) {
    const c = get(s, a.id);
    if (c.stage !== 'signing' || !c.byPaper) stop('現在沒有在等紙本。');
    if (waitOf(c, 'sign')) stop('已經上傳了，正在等對方確認。');
    past(s, a.date, '簽名的日期');
    if (seizedWhy(s) && a.date >= seizureOf(s)!.on) stop(seizedWhy(s));
    c.scan = { file: a.file, date: a.date };
    ask(s, c, { kind: 'sign', until: addDays(s.today, 7), lines: [`檔案：${a.file}`, `紙本上的簽名日期：${a.date}`, ...termLines(c)] }, true);
    Object.assign(lastAsk(c, 'sign')!, { sent: s.today, times: 1 });
    log(s, c, `上傳簽好的紙本，把確認連結交給${c.who}`);
  },
  drop(s, a) {
    const c = caseOf(s, a.id);
    if (!['recruit', 'draft'].includes(c?.stage)) stop('這一件已經送出或簽好，不能直接拿掉。');
    s.cases = s.cases.filter((x: Case) => x !== c);
  },
  /* 自己放進來的文件 */
  putDoc(s, a) {
    doc(s, a.name, a.on, a.onId, [`檔案：${a.file}`]);
    s.docs.at(-1).own = true;
  },

  /* 每月租金 */
  rent(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '收到的日期');
    const p = periodsOf(s, c).find((x) => x.key === a.period) ?? stop('請選是哪一期。');
    if (p.due > s.today) stop(`這一期 ${p.due} 才要付。`);
    if (p.due > lastDue(s)) stop(`房子 ${s.transfer.date} 過戶了，${p.due} 到期的租金歸買方。`);
    const hold = pending(s, c, p);
    if (hold && !a.as) stop('租期滿了，你還沒決定要不要續租。照收租金，可能變成沒有期限的合約。請先選這筆是租金，還是沒搬走的賠償。');
    /** 不當作同意續租的：選了賠償，或人已經搬走、當初沒有說好續租的。 */
    const stay = hold ? a.as === 'stay' : payWord(s, c, p) !== '租金';
    const extra = Math.max(0, a.amount - p.left);
    if (extra && !a.keep) stop(`這一期只剩 ${R.money(p.left)} 元沒收。多收了 ${R.money(extra)} 元的話，請勾下面的「多的先存著」。`);
    if (extra) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}多付的租金，先存著`), in: extra, out: 0, cat: '要還或代收的錢', what: 'credit', units: c.units.slice(), caseId: c.id, ...(s.transfer ? { late: 'sold' } : {}) });
    a = { ...a, amount: a.amount - extra };
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}${stay ? (hold ? '沒搬走的賠償' : '租期滿後的錢') : '租金'}，${p.from.slice(0, 7)}`), in: a.amount, out: 0, cat: '持有的收入', units: c.units.slice(), caseId: c.id, period: p.key, rentOf: p.from.slice(0, 7), ...(stay ? { stay: true } : {}), ...(s.transfer ? { late: 'sold' } : c.closedOn ? { late: 'closed' } : {}) });
    if (hold) log(s, c, a.as === 'stay' ? `${onDay(s, a.date)}收到租期滿後的 ${R.money(a.amount)} 元，你記成沒搬走的賠償，不是續租` : `${onDay(s, a.date)}收下租期滿後的租金 ${R.money(a.amount)} 元。你知道這樣可能變成沒有期限的合約`);
    if (c.closedOn || s.transfer) log(s, c, `${onDay(s, a.date)}收到${c.who}欠的租金 ${R.money(a.amount)} 元`);
    renewals(s);
  },
  /** 用之前多付的抵這一期。系統不自動抵，要有人按。 */
  useCredit(s, a) {
    const c = get(s, a.id);
    const p = periodsOf(s, c).find((x) => x.key === a.period && x.due <= lastDue(s) && x.left > 0 && !pending(s, c, x)) ?? stop('這一期不用再收了。');
    const n = Math.min(p.left, creditOf(s, c));
    if (!n) stop('沒有多付的租金可以抵。');
    const base = { date: s.today, units: c.units.slice(), caseId: c.id };
    s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}多付的租金，拿去抵 ${p.from.slice(0, 7)}`), in: 0, out: n, cat: '要還或代收的錢', what: 'credit' });
    s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}租金，${p.from.slice(0, 7)}，用多付的抵`), in: n, out: 0, cat: '持有的收入', period: p.key, rentOf: p.from.slice(0, 7), what: 'credit' });
    log(s, c, `用多付的租金抵 ${p.from.slice(0, 7)}，${R.money(n)} 元`);
    renewals(s);
  },
  /** 記下催過了。法律上要先寫明期限催過，逾期的租金才可能變成收回的理由。 */
  remind(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '催的日期');
    if (!lateOf(s, bundleOf(s, c).flatMap((x) => dueAll(s, x))).length) stop('現在沒有逾期的租金。');
    (c.reminds ??= []).push({ on: a.date, how: a.how, by: a.by });
    log(s, c, `${onDay(s, a.date)}用${a.how}催${c.who}付租金 ${R.money(bundleOf(s, c).flatMap((x) => lateOf(s, dueAll(s, x))).reduce((t, p) => t + p.left, 0))} 元${a.by ? `，請對方 ${a.by} 以前付` : ''}`);
  },
  /** 不收了：免除那幾期。說了就不能反悔（民法第 343 條）。 */
  waive(s, a) {
    const c = get(s, a.id);
    const list = dueAll(s, c).filter((p) => !a.period || p.key === a.period);
    if (!list.length) stop('現在沒有逾期的租金。');
    const total = list.reduce((t, p) => t + p.left, 0);
    c.waived ??= {};
    for (const p of list) c.waived[p.key] = (c.waived[p.key] ?? 0) + p.left;
    log(s, c, `你決定不向${c.who}收 ${list.map((p) => p.from.slice(0, 7)).join('、')} 的租金 ${R.money(total)} 元${tell(s, c, `不收租金的通知：${list.map((p) => p.from.slice(0, 7)).join('、')}，${R.money(total)} 元`)}`);
    renewals(s);
  },
  /** 續約開始了，上一份還有逾期的租金：用押金抵。抵完上一份就結束，剩下的押金轉到續約，不夠的再補收。 */
  offset(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '抵的日期');
    const all = bundleOf(s, c);
    const deps = all.flatMap((x) => depositsOf(s, x)).filter((d) => d.held);
    if (deps.some((d) => d.at === 'agent')) stop('押金還在業者那裡，要先交回給你。');
    const have = sum(deps);
    if (!have) stop('沒有押金可以抵。');
    let rest = Math.min(have, owedAtEnd(s, c));
    const used = rest;
    if (!used) stop('現在沒有逾期的租金。');
    const units = c.units.slice();
    for (const { of, p } of all.flatMap((o) => dueAll(s, o).map((q) => ({ p: q, of: o })))) {
      const x = Math.min(rest, p.left);
      if (x <= 0) break;
      s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}租金，${p.from.slice(0, 7)}，從押金抵`), in: x, out: 0, cat: '持有的收入', units, caseId: of.id, period: p.key, rentOf: p.from.slice(0, 7), what: 'offset', ...(s.transfer ? { late: 'sold' } : {}) });
      rest -= x;
    }
    let left = used;
    for (const d of deps) {
      const x = Math.min(left, d.amount);
      if (!x) break;
      left -= x;
      s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金，拿去抵租金`), in: 0, out: d.amount, amount: d.amount, cat: '押金', units, caseId: d.caseId, dep: d.id, move: 'offset' });
      if (d.amount > x) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金，抵完剩下的`), in: d.amount - x, out: 0, cat: '押金', units, caseId: d.caseId, dep: nid(s, 'p'), holder: 'seller', fromRenewal: true });
    }
    log(s, c, `用押金抵租金 ${R.money(used)} 元${tell(s, c, `押金抵租金的紀錄：${R.money(used)} 元，${a.date}`)}`);
    renewals(s);
  },
  /** 先結束上一份、之後再追：押金整筆留在上一份，欠款照列，之後仍能收、抵、不收、退。 */
  pursue(s, a) {
    const c = get(s, a.id);
    const next = startedNext(s, c) ?? stop('續約還沒開始。');
    if (c.pursue || c.closedOn) stop('上一份已經結束了。');
    Object.assign(c, { pursue: s.today, movedOut: addDays(next.from, -1), leaveWhy: '續約' });
    log(s, c, '上一份先結束，沒收的租金之後再追。押金留在這一份');
    renewals(s);
  },
  /** 修正租金：從合約這裡改，不從現金帳改（#1587「要改回到來源修正」）。 */
  fixRent(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    const c = get(s, e.caseId);
    const p = periodsOf(s, c).find((x) => x.key === e.period);
    if (e.what) stop('這一筆是抵來的，不能在這裡改金額。');
    if (!canFix(s, e)) stop('房子已經賣掉，過戶以前記的帳不能改。');
    if (e.settle) stop('從押金抵的，要用「修正結清的金額」來改。');
    if (p && a.amount > p.left + e.in) stop(`這一期只要收 ${R.money(p.amount)} 元。`);
    amend(s, e, { ...e, in: a.amount, date: a.date ?? e.date });
  },
  /** 修正一般的收支：項目、日期、收付方向、金額、類別、單位都能改。 */
  fixEntry(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    if (!e || e.dep || e.period || e.settle || e.by === 'agent' || ['credit', 'split', 'overback'].includes(e.what)) stop('這一筆不能在這裡修正。');
    if (!canFix(s, e)) stop('房子已經賣掉，過戶以前記的帳不能改。');
    amend(s, e, { ...e, item: a.item, date: a.date, in: a.dir === 'in' ? a.amount : 0, out: a.dir === 'in' ? 0 : a.amount, cat: a.cat, units: a.units, apart: undefined });
  },

  /** 記錯了、重複記了：加一筆反向的抵掉，兩筆都留著（#1587 只增不改）。 */
  voidEntry(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id) ?? stop('找不到這一筆。');
    allow(entryLock(s, e));
    reverse(s, e);
  },
  /** 和帶進來的是不同的兩筆：兩筆都算。 */
  notSame(s, a) {
    const e = s.entries.find((x: Entry) => x.id === a.id);
    if (!e || isBrought(e) || !live(s, e) || e.apart) stop('這一筆不用選。');
    e.apart = true;
  },

  /* 收押金、拿掉押金紀錄（留下反向的一筆） */
  collect(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '收到的日期');
    const { short, list } = depositState(s, c);
    if (!short) stop('押金已經收齊了。');
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}押金${list.length ? '，補收差額' : ''}`), in: short, out: 0, cat: '押金', units: c.units.slice(), caseId: c.id, dep: nid(s, 'p'), holder: 'seller' });
    if (endAsk(s, c, ['rescind'], '又收了押金，這一份自動結束')) c.rescind = null;
    log(s, c, `收到押金 ${R.money(short)} 元${tell(s, c, `押金收款單：收到押金 ${R.money(short)} 元，${a.date}`)}`);
  },
  /** 押金約定由業者保管（asset-lifecycle 的假資料）。畫面上沒有這個動作，只給起點用。 */
  addDepositAtAgent(s, a) {
    const c = get(s, a.id);
    const m = agentOf(s, c) ?? stop('這裡沒有業者在管。');
    s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`${label(s, c.units)}押金，${m.who}保管`), in: c.deposit, out: 0, cat: '押金', units: c.units.slice(), caseId: c.id, dep: nid(s, 'p'), holder: 'agent', heldBy: m.id });
    log(s, c, `押金 ${R.money(c.deposit)} 元由${m.who}收下`);
  },

  /* 點交：經手的一方送出，承租人確認才算數（#1588、#1626、ADR-0051 決議 3）。確認以前能修正，確認之後不能改也不能拿掉 */
  handSend(s, a) {
    const c = get(s, a.id);
    const agent = agentOf(s, c);
    if (agent && !a.by) stop(`點交由${agent.who}辦。`);
    const old = waitOf(c, a.kind);
    if (old && !a.again) stop(`已經在等${c.who}確認了。`);
    const other = waitOf(c);
    if (other && other !== old && a.kind === 'in') stop(`正在等${c.who}回覆另一件事，要先等到結果或收回。`);
    // 先試做一次：日期不對、裡面還有人，送出以前就擋下
    const trial = JSON.parse(JSON.stringify(s));
    (a.kind === 'in' ? doMoveIn : doMoveOut)(trial, a.id, a.date);
    if (old) close_(s, old, 'off', '修正後重寄');
    if (a.kind === 'out' && endAsk(s, c, ['stay'], '送出了搬走點交，這一份自動結束')) c.leaveAsk = null;
    const word = a.kind === 'in' ? '入住' : '搬走';
    ask(s, c, { kind: a.kind, day: a.date, by: a.by, meter: a.meter, photo: a.photo, until: addDays(s.today, 30), lines: [`${word}日期：${a.date}`, ...(a.meter ? [`電表度數：${a.meter}`] : []), ...(a.photo ? [`照片：${a.photo}`] : []), a.kind === 'in' ? '鑰匙：交給承租人' : '鑰匙：收回'] }, !!a.direct);
    if (!a.direct) log(s, c, `${a.by ? `${a.by}送出` : '送出'}${word}點交，${c.email ? `寄給${c.who}確認` : `等${c.who}當面確認`}`);
  },
  /** 重寄、過期後再寄、修正 Email：新的送出，舊的就作廢。點交重新算 30 天，提議仍照原本的期限（#1588）。 */
  resend(s, a) {
    const c = get(s, a.id);
    const x = waitOf(c) ?? stop('現在沒有在等確認。');
    if (!a.email && x.kind !== 'sign') stop('還沒填 Email。');
    if (a.email) c.email = a.email;
    Object.assign(x, { times: x.sent ? x.times + 1 : 1, sent: s.today, email: x.kind === 'sign' ? undefined : c.email, opened: undefined, ...(['in', 'out'].includes(x.kind) ? { until: addDays(s.today, 30) } : x.kind === 'sign' ? { until: addDays(s.today, 7) } : {}) });
    log(s, c, x.kind === 'sign' ? '重新產生確認連結，舊的不能用了' : `${x.times > 1 ? '重寄' : '送出'}確認連結給${c.who}${x.times > 1 ? '，舊的不能用了' : ''}`);
  },
  /** 承租人打開了連結。打開不算同意，也不算確認。 */
  opened(s, a) {
    const x = waitOf(get(s, a.id));
    if (x?.sent) x.opened ??= s.today;
  },
  /** 確認。連結由承租人按；當面或紙本由經手的一方代為記錄，並記下是哪一種。 */
  confirm(s, a) {
    const c = get(s, a.id);
    const x = waitOf(c) ?? stop('現在沒有在等確認。');
    const hand = ['in', 'out'].includes(x.kind);
    if (a.how === 'link' && (!x.sent || s.today > x.until)) stop('這個連結不能用了。');
    if (a.how === 'onsite' && !hand) stop('這一件要雙方在同一張紙本簽名，不能只是當面說好。');
    if (a.how === 'paper' && !a.file) stop('還沒放雙方簽好的紙本。');
    if (a.how === 'paper' && x.kind === 'sign') stop('紙本合約上傳之後，要由對方按連結確認。');
    if (a.how === 'paper' && !hand && s.today > x.until) stop('這一份已經過了期限。');
    if (a.how === 'urge') {
      if (x.kind !== 'out') stop('只有搬走點交能這樣記。');
      if (!isDate(a.urged) || a.urged > s.today) stop('催告的日期還沒填，或還沒到。');
    }
    if (x.by && a.how !== 'link' && !a.by) stop(`這次點交由${x.by}經手，要由對方記。`);
    Object.assign(x, { how: a.how, file: a.file, doneBy: a.how === 'link' ? undefined : (a.by ?? '你'), urged: a.urged });
    close_(s, x, 'ok');
    const how = howText(x);
    if (x.kind === 'in') doMoveIn(s, a.id, x.day!, x.by);
    if (x.kind === 'out') doMoveOut(s, a.id, x.day!, x.by);
    if (x.kind === 'rescind') doRescind(s, a.id);
    if (x.kind === 'sign') finishSign(s, a.id);
    const now = get(s, a.id);
    if (x.kind === 'stay') Object.assign(now, { leavingOn: null, leaveDate: null, leaveWhy: null, leaveAsk: null, leaveBy: null });
    const text = { in: '入住點交', out: '搬走點交', rescind: '解除合約', stay: '不搬了', sign: '這是自己簽的合約' }[x.kind];
    // 當面確認只是你自己記的：沒有對方的簽名，不寫成「對方確認了」
    log(s, now, a.how === 'onsite' ? `${x.doneBy}記下${now.who}當面同意${text}，${a.file ? `佐證：${a.file}` : '沒有附佐證'}` : a.how === 'urge' ? `${now.who}沒有來點交，${a.urged} 催告過，先往下結清` : `${now.who}${x.kind === 'stay' || x.kind === 'rescind' ? '同意' : '確認了'}${text}，${how}`);
    if (hand) {
      const paper = s.docs.filter((d: any) => d.onId === now.id && d.name.endsWith('點交紀錄')).at(-1);
      paper.info = [`承租人：${now.who}`, ...x.lines, `怎麼確認：${how}`, ...x.notes.map((n) => `補充：${n.text}`), ...(a.file ? [`檔案：${a.file}`] : [])];
    } else if (a.file) doc(s, `${label(s, now.units)}${x.kind === 'stay' ? '不搬了的同意書' : '解除合約同意書'}`, 'case', now.id, [`檔案：${a.file}`, '雙方在同一張紙上簽名', ...x.lines]);
    if (!hand && a.file) tell(s, now, `雙方簽好的${x.kind === 'stay' ? '不搬了' : '解除合約'}同意書`);
  },
  /** 承租人不同意，寫下原因。點交沒有「拒絕」：留成補充紀錄，連結還能用。提議一不同意就結束，合約照舊。 */
  object(s, a) {
    const c = get(s, a.id);
    const x = waitOf(c) ?? stop('現在沒有在等確認。');
    if (!x.sent || s.today > x.until) stop('這個連結不能用了。');
    if (['in', 'out'].includes(x.kind) && !a.text) stop('請寫哪裡不同意。');
    if (a.text) x.notes.push({ on: s.today, who: 'tenant', text: a.text });
    const said = a.text ? `：${a.text}` : '';
    if (x.kind === 'in' || x.kind === 'out') return void log(s, c, `${c.who}不同意${x.kind === 'in' ? '入住' : '搬走'}點交${said}`);
    close_(s, x, 'no');
    if (x.kind === 'rescind') c.rescind = null;
    if (x.kind === 'stay') c.leaveAsk = null;
    log(s, c, x.kind === 'sign' ? `${c.who}說這份合約不是自己簽的${said}` : `${c.who}不同意${x.kind === 'rescind' ? '解除，合約照舊' : '，照原本的日子搬'}${said}`);
  },
  /** 確認之後的補充紀錄，雙方都能加；紀錄本身不變。 */
  note(s, a) {
    const c = get(s, a.id);
    const x = asksOf(c).find((y) => y.id === a.ask) ?? stop('找不到這一筆紀錄。');
    if (!a.text) stop('還沒寫補充什麼。');
    x.notes.push({ on: s.today, who: a.who ?? 'owner', text: a.text });
    log(s, c, `${a.who === 'tenant' ? c.who : '你'}補充：${a.text}`);
  },
  /** 對方確認以前收回。連結同時失效，紀錄留在歷史。 */
  withdraw(s, a) {
    const c = get(s, a.id);
    const x = waitOf(c) ?? stop('現在沒有在等確認。');
    if (x.by) stop(`這是${x.by}送出的，要由對方修正。`);
    close_(s, x, 'off', '你收回了');
    if (x.kind === 'rescind') c.rescind = null;
    if (x.kind === 'stay') c.leaveAsk = null;
    log(s, c, { in: '修正：收回入住點交，還沒入住', out: '修正：收回搬走點交，還沒搬走', rescind: '收回解除，合約照舊', stay: '不請承租人同意了，照原本的日子搬', sign: '收回上傳的紙本合約' }[x.kind]);
  },
  /** 沒有 Email 的承租人：印出來交給他，記下哪天交的。 */
  gave(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '交給對方的日期');
    const list = slipsOf(c).filter((x) => !x.given);
    if (!list.length) stop('沒有要交給對方的紙本。');
    list.forEach((x) => (x.given = a.date));
    log(s, c, `${a.date} 印出來交給${c.who}：${list.map((x) => x.text.split('：')[0]).join('、')}`);
  },

  /* 登錄之前就有承租人：補上現在的合約。不用重簽，也不寄給承租人（民法第 153 條、第 421 條） */
  existing(s, a) {
    // 沒說好到哪天，或約了超過一年又沒有寫下來：都算沒有期限（民法第 422 條）
    const said = a.to;
    if (!a.to || (a.written === 'no' && addMonths(a.from, 12) <= a.to)) a = { ...a, to: FOREVER };
    const against = a.to !== FOREVER && a.to < s.today && a.against === 'yes';
    if (against) {
      past(s, a.askedOn, '告訴對方不續租的日期');
    }
    if (a.recordFrom && a.recordFrom < a.from) stop('不能早於合約開始那天。');
    if (a.from > s.today) stop('這裡只補已經開始的合約。還沒開始的，請用「出租」。');
    const id = nid(s, 'c');
    let x = s;
    for (const act of [{ type: 'arrange', kind: 'lease', units: [a.unit], id }, { type: 'agree', id, who: a.who }, { type: 'fillTerms', id, from: a.from, to: a.to, rent: a.rent, deposit: a.deposit }, { type: 'sendSign', id }, { type: 'signed', id }]) {
      const r = R.apply(x, act);
      if (r.blocked) stop(r.blocked);
      x = r.state;
    }
    Object.assign(s, x);
    const c = get(s, id);
    Object.assign(c, { signedOn: a.from, movedIn: a.from, recordFrom: a.recordFrom || s.today, email: a.email || '', paper: true, written: a.written !== 'no', notarized: a.notarized === 'yes', ...(said && said !== a.to ? { saidTo: said } : {}), ...(against ? { asked: a.askedOn } : {}) });
    // 沒有寫下來、也沒有檔案：就沒有文件可以放
    if (a.file) Object.assign(s.docs.at(-1), { info: [`檔案：${a.file}`, `承租人：${a.who}`, `租期：${termText(c)}`, OWN_WORD] });
    else s.docs.pop();
    if (a.deposit) s.entries.push({ id: nid(s, 'e'), date: a.from, item: cj(`${label(s, c.units)}押金，登錄前就收的`), in: a.deposit, out: 0, cat: '押金', units: c.units.slice(), caseId: id, dep: nid(s, 'p'), holder: 'seller' });
    log(s, c, `補上登錄之前就有的合約。${OWN_WORD}`);
  },
  /* 補錯了：整份拿掉重填。記過租金就不能拿掉，要先修正那幾筆 */

  /* 承租人要搬走、修正與拿掉（#1585） */
  leave(s, a) {
    const c = get(s, a.id);
    if (renewalOf(s, c)) stop('續約還在辦。要先不續約，才能記承租人要搬走。');
    if (waitOf(c)) stop(`正在等${c.who}確認，要先等到結果或收回。`);
    if (a.date < s.today) stop(`最後一天不能早於今天 ${s.today}。`);
    const open = endless(s, c);
    if (!open && a.date > c.to) stop(`合約只到 ${c.to}，最後一天不能更晚。要住更久請用續約。`);
    if (open && a.by === 'owner') {
      // 屋主收回沒有期限的合約：要有理由，至少一個月前通知，落在月底（土地法第 100 條、民法第 450 條第 3 項）
      const why = REASONS.find((x) => x.value === a.reason) ?? stop('還沒選為什麼要收回。沒有這幾種理由，要和承租人說好才能結束。');
      const first = earliestEnd(s, a.reason);
      if (a.date < first) stop(`最早只能到 ${first}：要至少${a.reason === 'rebuild' ? '三個月' : '一個月'}前通知，而且落在月底。`);
      if (a.date !== lastOfMonth(a.date)) stop(`要落在月底，例如 ${lastOfMonth(a.date)}。`);
      Object.assign(c, { leavingOn: s.today, leaveDate: a.date, leaveBy: 'owner', leaveWhy: `你收回：${why.label.split('：')[0]}` });
      doc(s, `${label(s, c.units)}收回房子的通知`, 'case', c.id, [...(a.file ? [`檔案：${a.file}`] : []), `通知：${c.who}`, `理由：${why.label}`, `最後一天：${a.date}`]);
      log(s, c, `通知${c.who}住到 ${a.date}，理由：${why.label}`);
      return;
    }
    Object.assign(c, { leavingOn: s.today, leaveDate: a.date, leaveBy: a.by ?? 'both', leaveFile: a.file || null, leaveWhy: open && a.by === 'tenant' ? '承租人通知要搬' : open || a.date < c.to ? '雙方說好提早搬' : '合約到期不續' });
    if (a.file) doc(s, `${label(s, c.units)}說好搬走的紙本`, 'case', c.id, [`檔案：${a.file}`, `最後一天：${a.date}`]);
    log(s, c, `記下${c.who}住到 ${a.date}，${c.leaveWhy}。你自己記的，${a.file ? `附了 ${a.file}` : '對方還沒確認'}`);
  },
  /** 說好要搬又不搬：對方同意，或雙方簽的紙本（#1585「拿掉退租」）。登記錯而且沒通知過對方的，走 REVERTS 直接拿掉。 */
  unleave(s, a) {
    const c = get(s, a.id);
    if (!c.leaveDate) stop('現在沒有記要搬走。');
    if (s.today > R.tenancyEnd(s, c)) stop('租期已經滿了，不能拿掉。要繼續租，請用續約。');
    if (waitOf(c)) stop(`正在等${c.who}確認，要先等到結果或收回。`);
    const until = min(addDays(s.today, 7), addDays(c.leaveDate, -1));
    if (!a.file && !c.email) stop('沒有對方的 Email，要用雙方簽好的紙本。');
    if (!a.file && until < s.today) stop('明天就要搬了，來不及寄信請對方同意。雙方說好的話，用簽好的紙本。');
    ask(s, c, { kind: 'stay', until: a.file ? s.today : until, lines: [`原本說好：住到 ${c.leaveDate}`, `改成：不搬了，照原本的合約${c.to === FOREVER || c.to < s.today ? '繼續住，沒有期限' : `住到 ${c.to}`}`] }, !!a.file);
    if (a.file) return MORE.confirm(s, { id: a.id, how: 'paper', file: a.file });
    c.leaveAsk = { on: s.today, until };
    log(s, c, `寄信請${c.who}同意不搬了`);
  },
  /** 租期滿了，先不決定。只留紀錄，待辦還在。 */
  later(s, a) {
    const c = get(s, a.id);
    if (!staying(s, c)) stop('現在不用決定要不要續租。');
    c.laterOn = s.today;
    log(s, c, '租期滿了，你選了先不決定');
  },
  /** 到期沒搬：記下你請他搬走。要馬上說才算反對；已經收了之後的租金，就是沒有期限的合約（民法第 451 條）。 */
  ask(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '通知的日期');
    allow(tooLate(s, c, a.date));
    c.asked = a.date;
    doc(s, `${label(s, c.units)}請承租人搬走的通知`, 'case', c.id, [...(a.file ? [`檔案：${a.file}`] : []), `通知：${c.who}`, `通知日期：${a.date}`]);
    log(s, c, `${a.date} 通知${c.who}搬走`);
  },

  /* 退押金並結清：扣下的押金算收入（#1587），欠的租金先抵（條例第 7 條） */
  settle(s, a) {
    const c = get(s, a.id);
    if (!c.movedOut && !c.refusedOn) stop('承租人還沒搬走。');
    if (c.closedOn) stop('已經結清了。金額不對，用「修正結清的金額」。');
    allow(badDay.settle(s, c, a.date));
    // 續約開始後上一份還逾期的租金時，押金和逾期的租金都在上一份：兩份一起結清
    const all = bundleOf(s, c);
    const done = payOut(s, c, all, a);
    if (a.comp) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}買方不承接，給${c.who}的補償`), in: 0, out: a.comp, cat: '持有的支出', what: 'comp', units: c.units.slice(), caseId: c.id, late: 'sold' });
    Object.assign(c, { closedOn: s.today, endedBy: c.refusedOn ? '買方不承接，雙方說好結束' : c.leaveWhy ?? '合約到期不續', settledWith: all.filter((x) => x !== c).map((x) => x.id), ...(a.comp ? { comp: a.comp } : {}), ...(s.transfer ? { lateSettle: true } : {}) });
    for (const x of all.filter((o) => o !== c)) {
      Object.assign(x, { closedOn: s.today, movedOut: addDays(startedNext(s, x)!.from, -1), endedBy: '續約' });
      log(s, x, '和續約那一份一起結清');
    }
    log(s, c, `${done.total ? `押金 ${R.money(done.total)} 元，${splitText(done)}，` : ''}${done.over ? `退還多收的租金 ${R.money(done.over)} 元，` : ''}${a.comp ? `另外補償 ${R.money(a.comp)} 元，` : ''}結清${done.total ? tell(s, c, `押金退還證明：${splitText(done)}`) : ''}`);
  },
  /** 結清的金額記錯：加修正紀錄，原本的帳留著；狀態仍是結清，不倒回去（#1585、#1587 只增不改）。 */
  fixSettle(s, a) {
    const c = get(s, a.id);
    const old = depositResult(s, c);
    if (!c.closedOn || (c.endedBy === '續約' && !c.pursue) || c.rescindedOn || !old) stop('這一件沒有結清的金額要修正。');
    if (s.transfer && !c.lateSettle) stop('房子已經賣掉，過戶以前記的帳不能改。');
    allow(badDay.settle(s, c, a.date));
    if ((a.rentPart ?? 0) === old!.rent && (a.fixPart ?? 0) === old!.fix && (a.overBack ?? settledOver(s, c)) === settledOver(s, c)) stop('和原本的金額一樣，沒有東西要修正。');
    const all = bundleOf(s, c);
    s.entries.filter((e: Entry) => all.some((x) => x.id === e.caseId) && e.settle && live(s, e)).forEach((e: Entry) => reverse(s, e));
    for (const d of all.flatMap((x) => depositsOf(s, x)).filter((x) => x.at === 'tenant' && !isExcess(s, x))) {
      const m = s.entries.filter((e: Entry) => e.dep === d.id && e.move === 'tenant').at(-1);
      // 先抵掉退還的那一筆，押金回到還沒分配的樣子，下面馬上重新分一次
      s.entries.push({ ...m, id: nid(s, 'e'), item: `抵掉記錯的：${m.item}`, in: m.out, out: 0, move: 'seller', what: 'undo' });
    }
    const done = payOut(s, c, all, a, true);
    log(s, c, `修正結清的金額：原本${splitText(old!)}，改成${splitText(done)}。仍是結清${tell(s, c, `押金退還的修正：${splitText(done)}`)}`);
  },

  /* 續約（#1471、#1553） */
  renew(s, a) {
    const c = get(s, a.id);
    if (renewalOf(s, c)) stop('已經有一份續約在辦了。');
    if (goingOf(s, c.units[0])) stop('已經在找下一位承租人。要續約，請先不找下一位。');
    if (waitOf(c)) stop(`正在等${c.who}確認，要先等到結果或收回。`);
    s.cases.push({ id: a.newId, type: 'lease', units: c.units.slice(), stage: 'draft', who: c.who, email: c.email, renewOf: c.id, createdOn: s.today, notarized: false, log: [] });
    s.seq++;
    log(s, c, '開始辦續約');
  },
  renewTerms(s, a) {
    const c = get(s, a.id);
    const old = oldOf(s, c)!;
    checkRenewal(s, c, old, a.from, a.to);
    Object.assign(c, { from: a.from, to: a.to, rent: a.rent, deposit: a.deposit, email: a.email || '', early: a.early, notarized: a.notarized === 'yes' });
  },
  renewSigned(s, a) {
    const c = get(s, a.id);
    if (c.stage !== 'signing') stop('還沒送出簽名。');
    if (c.byPaper && !a.checked) stop('紙本簽的，要先上傳，再由對方確認。');
    if (!a.checked) allow(seizedWhy(s));
    const old = oldOf(s, c)!;
    checkRenewal(s, c, old, c.from, c.to);
    Object.assign(c, { stage: 'signed', signedOn: c.scan?.date ?? s.today, limitsText: R.limits(s) });
    doc(s, `${label(s, c.units)}續約合約`, 'case', c.id, [...termLines(c), ...(c.scan ? [`檔案：${c.scan.file}`] : [])]);
    log(s, c, `雙方都簽好了${tell(s, c, '簽好的續約合約')}`);
    // 沒有期限的合約改簽有期限的：原本那一份就到新的開始前一天
    if (old.to === FOREVER) Object.assign(old, { to: addDays(c.from, -1), wasOpen: true });
    if (addDays(old.to, 1) < c.from) old.gap = { from: addDays(old.to, 1), to: addDays(c.from, -1) };
    Object.assign(old, { leavingOn: null, leaveDate: null, leaveWhy: null, leaveBy: null });
    renewals(s);
  },
  /** 續約後押金變少：退差額。 */
  refundExcess(s, a) {
    const c = get(s, a.id);
    past(s, a.date, '退還的日期');
    const list = depositsOf(s, c).filter((d) => d.held && isExcess(s, d));
    if (list.some((d) => d.at === 'agent')) stop('押金還在業者那裡，要先交回給你。');
    list.forEach((d) => s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}押金差額退還${c.who}`), in: 0, out: d.amount, amount: d.amount, cat: '押金', units: c.units.slice(), caseId: c.id, dep: d.id, move: 'tenant' }));
    log(s, c, `退還押金差額 ${R.money(sum(list))} 元${tell(s, c, `押金差額收款單：退還 ${R.money(sum(list))} 元，${a.date}`)}`);
  },

  /* 起租前解除：雙方同意才算（#1554） */
  rescind(s, a) {
    const c = get(s, a.id);
    if (c.stage !== 'signed' || c.movedIn || s.today >= c.from) stop('租期已經開始，要走搬走的步驟。');
    if (waitOf(c)) stop(`正在等${c.who}回覆，要先等到結果或收回。`);
    if (!a.why?.trim()) stop('還沒寫為什麼。');
    if (a.why.length > 200) stop('原因最多 200 個字。');
    const held = depositState(s, c).held;
    const rentPaid = paidRent(s, c);
    const cap = compCap(s, c);
    if (a.comp > cap.max) stop(cap.max ? `補償最多一個月租金，也就是 ${R.money(cap.max)} 元。` : `${cap.why}不能要補償。`);
    if (a.payer === 'tenant' && a.comp > held + rentPaid) stop(held + rentPaid ? `承租人給的補償從已收的錢扣，已收只有 ${R.money(held + rentPaid)} 元。` : '還沒收過錢，沒有錢可以扣補償。');
    const until = min(addDays(s.today, 7), addDays(c.from, -1));
    const got = held + rentPaid;
    c.rescind = { on: s.today, why: a.why.trim(), payer: a.payer, comp: a.comp, held, rentPaid, refund: a.payer === 'tenant' ? got - a.comp : got + a.comp, until };
    ask(s, c, { kind: 'rescind', until, lines: [`原因：${c.rescind.why}`, `已收的押金：${R.money(held)} 元`, `已收的租金：${R.money(rentPaid)} 元`, `補償：${a.comp ? `${a.payer === 'tenant' ? `${c.who}補償陳先生` : `陳先生補償${c.who}`} ${R.money(a.comp)} 元` : '沒有'}`, `要退還${c.who}：${R.money(c.rescind.refund)} 元`] });
    log(s, c, c.email ? `寄信請${c.who}同意解除合約` : `寫好解除的內容，等${c.who}在紙本簽名`);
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
    if (r.payer === 'owner' && r.comp) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}解除合約，給${c.who}的補償`), in: 0, out: r.comp, cat: '持有的支出', what: 'comp', units: c.units.slice(), caseId: c.id });
    c.closedOn = s.today;
    log(s, c, `退還 ${R.money(r.refund)} 元，結清${tell(s, c, `退款紀錄：解除合約，退還 ${R.money(r.refund)} 元，${a.date}`)}`);
  },

  /* 委託代管 */
  /** 代管費由業者自己記，系統不自動扣（#1587「業者記的」、#1621）。委託有效才能記。 */
  agentFee(s, a) {
    const m = get(s, a.id, 'mandate');
    if (m.stage !== 'signed' || s.today < m.from || s.today > mandateEnd(m)) stop('委託沒有在進行，不能記。');
    const month = a.month ?? s.today.slice(0, 7);
    if (feeIn(s, m, month)) stop(`${month} 的代管費已經記過了。`);
    const n = a.amount ?? m.fee;
    s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`${label(s, m.units)}代管費，${month}`), in: 0, out: n, cat: '付給業者', units: m.units.slice(), caseId: m.id, feeOf: month, by: 'agent', mandateId: m.id });
    log(s, m, `${m.who}記了 ${month} 的代管費 ${R.money(n)} 元`);
  },
  deliver(s, a) {
    const m = get(s, a.id, 'mandate');
    past(s, a.date, '收到的日期');
    const { net } = agentHolds(s, m);
    const list = agentEntries(s, m).filter((e: Entry) => !e.settledOn);
    if (!list.length) stop('現在沒有代收的錢要交給你。');
    list.forEach((e: Entry) => (e.settledOn = a.date));
    (m.delivered ??= []).push({ on: a.date, amount: net, ids: list.map((e: Entry) => e.id) });
    log(s, m, net < 0 ? `你付給${m.who}代管費 ${R.money(-net)} 元` : `收到${m.who}交來 ${R.money(net)} 元`);
  },
  back(s, a) {
    const m = get(s, a.id, 'mandate');
    (m.back ??= {})[a.key] = s.today;
    if (a.key === 'notice') doc(s, `${label(s, m.units)}通知承租人改付給你`, 'case', m.id, [`從 ${addDays(mandateEnd(m), 1)} 起，租金付給陳先生，報修找陳先生`, `${a.by ?? '你'}通知的`]);
    log(s, m, { docs: '收到合約與點交文件', keys: '收到鑰匙', deposit: `收到${m.who}交來的押金`, notice: `${a.by ?? '你'}通知承租人改付給你` }[a.key as string]!);
  },

  /* 賣掉 */
  sell(s, a) {
    allow(badDay.sell(s, a.date));
    if (a.price && !(Number.isInteger(a.price) && a.price > 0)) stop('賣價只填數字。');
    asOf(s, a.date, () => {
      const r = R.apply(s, { type: 'arrange', kind: 'sale', units: s.units.map((u: any) => u.id), id: a.id });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
      s.seq++;
    });
    // 買賣合約那一份文件用編號認，不用名稱
    saleOf(s)!.doc = s.docs.at(-1).id;
    if (a.price) saleOf(s)!.price = a.price;
    log(s, saleOf(s)!, `${onDay(s, a.date)}簽了買賣合約${a.price ? `，賣價 ${R.money(a.price)} 元` : ''}`);
  },
  transfer(s, a) {
    allow(transferBlock(s));
    const day = a.date ?? s.today;
    allow(badDay.transfer(s, day));
    allow(badDay.handover(s, a.handover ?? ''));
    s.atSale = JSON.parse(JSON.stringify({ today: day, regs: s.regs, cases: s.cases, title: s.title, mark: s.mark, mortgageCleared: s.mortgageCleared && s.mortgageCleared <= day ? s.mortgageCleared : null }));
    asOf(s, day, () => {
      const r = R.apply(s, { type: 'transfer' });
      if (r.blocked) stop(r.blocked);
      Object.assign(s, r.state);
      Object.assign(s.transfer, { handover: a.handover || null, proof: a.proof || null });
      s.transfer.doc = doc(s, SOLD_DOC, 'case', saleOf(s)!.id, [`登記完成日：${day}`, '登記原因：買賣', '新的所有權人：買方', a.proof ? `證明：${a.proof}` : '沒附證明', '你自己記的，平台沒有核對']);
    });
    // 賣價只記在買賣上，頁首、現金帳和買賣合約都讀它
    const sale = saleOf(s)!;
    const price = a.price && a.price !== sale.price ? `，賣價${sale.price ? '改成' : ''} ${R.money(a.price)} 元` : '';
    if (a.price) sale.price = a.price;
    log(s, saleOf(s)!, `${onDay(s, day)}所有權移轉登記完成，房子是買方的了。你自己記的，平台沒有核對${price}`);
  },
  /** 交屋日後來才知道、或記錯了：只影響和買方分錢。 */
  handover(s, a) {
    if (!s.transfer) stop('還沒過戶。');
    allow(badDay.handover(s, a.date ?? ''));
    if (splitsOf(s).some((x) => x.given)) stop('已經記了分給買方的租金。要改交屋日，先修正那幾筆。');
    s.transfer.handover = a.date || null;
    log(s, saleOf(s)!, a.date ? `交屋日記成 ${a.date}` : '交屋日改成還沒填');
  },
  proof(s, a) {
    if (!s.transfer) stop('還沒過戶。');
    s.transfer.proof = a.file;
    const d = s.docs.find((x: any) => x.id === s.transfer.doc);
    d.info = d.info.map((x: string) => (x === '沒附證明' || x.startsWith('證明：') ? `證明：${a.file}` : x));
    log(s, saleOf(s)!, '補上過戶的證明');
  },
  /** 月中過戶：已經收的那一期，照天數分給買方。約定不同時得改金額，要寫原因（民法第 373 條）。 */
  split(s, a) {
    const x = splitsOf(s).find((y) => y.id === a.split) ?? stop('找不到這一期。');
    past(s, a.date, '交給買方的日期');
    if (x.left <= 0) stop('這一期已經分好了。');
    if (a.amount > x.paid - x.given) stop(`這一期只收了 ${R.money(x.paid)} 元，不能分更多。`);
    if (a.amount !== x.left && !a.why) stop('金額和照天數算的不同，請寫為什麼。');
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, x.units)}租金，${x.label}，分給買方${a.why ? `（${a.why}）` : ''}`), in: 0, out: a.amount, cat: '持有的收入', what: 'split', splitOf: x.id, base: x.left, units: x.units, caseId: x.caseId, late: 'sold' });
    log(s, saleOf(s)!, `${cj(label(s, x.units))}${x.label} 的租金，分給買方 ${R.money(a.amount)} 元`);
  },
  /** 多付、還沒抵掉的租金，跟著合約交給買方。 */
  creditToBuyer(s, a) {
    const c = get(s, a.id);
    const n = creditOf(s, c);
    if (!n) stop('沒有多付的租金要交。');
    past(s, a.date, '交給買方的日期');
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, c.units)}多付的租金，交給買方`), in: 0, out: n, cat: '要還或代收的錢', what: 'credit', toBuyer: true, units: c.units.slice(), caseId: c.id, late: 'sold' });
    log(s, saleOf(s)!, `${label(s, c.units)}${c.who}多付的租金 ${R.money(n)} 元交給買方`);
  },
  /** 買方不承接這份合約：合約仍在你和承租人之間，由你和他說好怎麼結束、把錢退清。 */
  refuse(s, a) {
    const c = get(s, a.id);
    if (!s.transfer) stop('還沒過戶，買方還沒有要決定。');
    if (c.takenOver || R.leaseOutcome(s, c).key === 'follow') stop('這份合約跟著房子走，買方要接。');
    if (waitOf(c)) stop(`正在等${c.who}確認，要先等到結果。`);
    c.refusedOn = s.today;
    log(s, c, `記下買方不承接。合約還在你和${c.who}之間，要說好怎麼結束`);
  },
  /** 書面通知換出租人：只通知真的換了的那幾位（民法第 425 條）。買方後來才同意承接的，再通知一次。 */
  notify(s) {
    if (!saleOf(s)) stop('還沒有要賣，不用通知承租人換出租人。');
    const list = toNotify(s);
    if (!list.length) stop(newLandlord(s).length ? '已經通知過了。' : '現在沒有換出租人的合約，不用通知。');
    s.notified = s.today;
    s.notifiedTo = [...(s.notifiedTo ?? []), ...list.map(tenantKey)];
    log(s, saleOf(s)!, `書面通知${list.map((c) => c.who).join('、')}換出租人`);
    doc(s, NOTICE_DOC, 'case', saleOf(s)!.id, [`通知日期：${s.today}`, `通知：${list.map((c) => c.who).join('、')}`]);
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
    log(s, saleOf(s)!, `${onDay(s, day)}${label(s, [a.unit])}搬空`);
  },

  /* 時間往前走：業者每月收租、續約起租那天接上、同意期限到了失效 */
  goto(s, a) {
    while (s.today < a.to) {
      s.today = addDays(s.today, 1);
      const day = s.today;
      // 過戶之後，還在等回覆的提議照樣會到期
      for (const c of s.cases) {
        const x = waitOf(c, 'rescind', 'stay');
        if (!x || x.until >= day) continue;
        close_(s, x, 'off', '期限內沒有回覆');
        if (x.kind === 'rescind') c.rescind = null;
        else c.leaveAsk = null;
        log(s, c, x.kind === 'rescind' ? `${c.who}沒有在期限內同意解除，合約照舊` : `${c.who}沒有在期限內同意，照原本的日子搬`);
      }
      if (s.transfer) continue;
      agentRents(s, day);
      if (a.auto && day < a.to)
        for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.movedIn && !x.movedOut && !x.closedOn && !agentOf(s, x)))
          for (const p of periodsOf(s, c).filter((q) => q.due === day && q.left && !gone(c, q.due) && !pending(s, c, q))) MORE.rent(s, { id: c.id, period: p.key, date: day, amount: p.left });
      renewals(s);
    }
  },
};
/** 為什麼現在不能拿掉過戶紀錄。空字串是可以。 */
export function untransferBlock(s: State): string {
  const gone = R.deposits(s).filter((d: Deposit) => d.at === 'buyer');
  const taken = s.cases.filter((c: Case) => c.takenOver);
  if (taken.length) return cj(`買方已經承接${taken.map((c: Case) => label(s, c.units)).join('、')}的合約，不能再拿掉過戶紀錄。`);
  if (s.vacatedAfter) return '過戶之後已經記了有人搬走，不能再拿掉過戶紀錄。';
  const refused = s.cases.filter((c: Case) => c.refusedOn && c.closedOn);
  if (refused.length) return cj(`${refused.map((c: Case) => label(s, c.units)).join('、')}的合約已經因為買方不承接而結清，不能再拿掉過戶紀錄。`);
  if (s.entries.some((e: Entry) => live(s, e) && (e.what === 'split' || e.toBuyer))) return '已經記了交給買方的租金。要拿掉過戶紀錄，先到現金帳修正那幾筆。';
  // 同一戶有兩筆押金（續約後補收過差額）時，只寫一次
  return gone.length ? cj(`${[...new Set(gone.map((d: Deposit) => label(s, d.units)))].join('、')}的押金已經交給買方。要拿掉過戶紀錄，先到「押金」修正那一筆。`) : '';
}
/** 修正一筆帳：加一筆反向的，再加一筆正確的，收據跟到正確的那筆（和 AssetRules 的 correct 相同，多了項目、日期與收付方向）。 */
function amend(s: State, e: Entry, right: Entry) {
  if (e.fix === 'reverse' || !live(s, e)) stop('這一筆修正過了。要再改，請修正後來那一筆。');
  past(s, right.date);
  if (['item', 'date', 'in', 'out', 'cat'].every((k) => e[k] === right[k]) && e.units.join() === right.units.join()) stop('和原本那一筆一樣，沒有東西要修正。');
  reverse(s, e);
  const id = nid(s, 'e');
  s.docs.forEach((d: any) => d.on === 'entry' && d.onId === e.id && (d.onId = id));
  s.entries.splice(s.entries.indexOf(e) + 2, 0, { ...right, id, item: `${right.item.replace(/（修正後）$/, '')}（修正後）`, fix: 'right', group: e.group });
}
/** 代管中到期的租金，業者收到就記；屋主不用做事。代管費不在這裡扣，由業者自己記。 */
function agentRents(s: State, day: string) {
  for (const c of s.cases.filter((x: Case) => x.type === 'lease' && x.movedIn && !x.movedOut && !x.closedOn)) {
    const m = agentOf(s, c);
    if (!m) continue;
    for (const p of periodsOf(s, c).filter((q) => q.due >= m.from && q.due <= day && q.left > 0 && !gone(c, q.due))) {
      s.entries.push({ id: nid(s, 'e'), date: day, item: cj(`${label(s, c.units)}${payWord(s, c, p)}，${p.from.slice(0, 7)}，${m.who}代收`), in: p.left, out: 0, cat: '持有的收入', units: c.units.slice(), caseId: c.id, period: p.key, rentOf: p.from.slice(0, 7), by: 'agent', mandateId: m.id });
    }
  }
}
/** 這個月業者記過代管費了嗎。 */
export const feeIn = (s: State, m: Case, month: string): Entry | undefined => s.entries.find((e: Entry) => e.mandateId === m.id && e.feeOf === month && live(s, e));

/* ---------- 承租人的確認：共用的幾個小步驟 ---------- */
function ask(s: State, c: Case, x: { kind: AskKind; until: string; lines: string[]; day?: string; by?: string; meter?: string; photo?: string }, paper = false) {
  const mail = !!c.email && !paper;
  (c.asks ??= []).push({ id: nid(s, 'q'), on: s.today, sent: mail ? s.today : null, times: mail ? 1 : 0, email: mail ? c.email : undefined, notes: [], state: 'wait', ...x } as Confirm);
}
function close_(s: State, x: Confirm, state: 'ok' | 'no' | 'off', why?: string) {
  Object.assign(x, { state, doneOn: s.today, why });
}
/** 正在等的那一種如果還在，就結束它。有結束回 true。 */
function endAsk(s: State, c: Case, kinds: AskKind[], why: string): boolean {
  const x = waitOf(c, ...kinds);
  if (x) close_(s, x, 'off', why);
  return !!x;
}
/** 已經寄過和搬走有關的東西給對方：就不能再當成「記錯了」自己拿掉。 */
export const told = (c: Case) => c.leaveBy === 'owner' || asksOf(c).some((x) => (x.kind === 'out' || x.kind === 'stay') && !!x.sent);
export const howText = (x: Confirm): string =>
  x.how === 'link' ? '從連結確認' : x.how === 'onsite' ? `當面說好，${x.doneBy}自己記的，${x.file ? '有附佐證' : '沒有附佐證'}` : x.how === 'urge' ? `對方沒有來點交，${x.urged} 催告過` : ['in', 'out'].includes(x.kind) ? `現場確認，在紙本簽名，${x.doneBy}代為記錄` : '雙方在紙本簽名';
/** 該讓承租人知道的事：有 Email 就寄信，沒有就要印出來交給他（#1588、#1554）。回傳接在經過後面的話。 */
function tell(s: State, c: Case, text: string): string {
  if (c.email) return `，寄信告訴${c.who}了`;
  (c.slips ??= []).push({ id: nid(s, 't'), on: s.today, text: cj(text), given: null });
  return '';
}
export interface Slip {
  id: string;
  on: string;
  text: string;
  given: string | null;
}
export const slipsOf = (c: Case): Slip[] => c.slips ?? [];
/** 起租前已經收到的租金。 */
const paidRent = (s: State, c: Case): number => s.entries.filter((e: Entry) => e.caseId === c.id && e.period && live(s, e)).reduce((t: number, e: Entry) => t + e.in, 0);
/** 合約第 14 條：租期中一方能不能自己提早結束。 */
export const EARLY = { yes: '可以提早結束，要先通知對方', no: '不能提早結束，要雙方談好' } as const;
/** 起租前解除，補償最多多少（#1554「退多少與怎麼記帳」）。離起租日從送出那天算；誰反悔都是同一個上限。 */
export function compCap(s: State, c: Case): { max: number; why: string } {
  if (c.early === 'yes') {
    const far = addMonths(s.today, 1) <= c.from;
    return far ? { max: 0, why: '合約寫可以提早結束，現在離開始還有一個月以上，' } : { max: c.rent, why: '合約寫可以提早結束，現在離開始不到一個月，' };
  }
  return { max: c.rent, why: '合約寫不能提早結束，補償由雙方談。' };
}
const splitText = (r: { back: number; rent: number; fix: number }) => `退還 ${R.money(r.back)} 元${r.rent ? `、抵租金 ${R.money(r.rent)} 元` : ''}${r.fix ? `、扣修理費 ${R.money(r.fix)} 元` : ''}`;

/** 確認過的入住。房子過戶之後才確認的，點交仍是過戶以前的事。 */
function doMoveIn(s: State, id: string, day: string, by?: string) {
  allow(badDay.moveIn(s, get(s, id), day));
  handOver(s, 'handIn', id, day);
  const now = get(s, id);
  if (!s.transfer) agentRents(s, s.today);
  now.log.push({ on: day, text: cj(`${now.who}入住${by ? `，${by}辦的點交` : ''}`) });
}
function doMoveOut(s: State, id: string, day: string, by?: string) {
  const c = get(s, id);
  if (renewalOf(s, c)) stop('續約還在辦。要先不續約，才能記承租人搬走。');
  if (c.movedIn) allow(badDay.moveOut(s, c, day));
  handOver(s, 'handOut', id, day);
  const now = get(s, id);
  now.leaveWhy ??= day < now.to ? '雙方說好提早搬' : '合約到期不續';
  now.log.push({ on: day, text: cj(`${now.who}搬走，鑰匙交回${by ? `，${by}辦的點交` : ''}`) });
}
function handOver(s: State, type: 'handIn' | 'handOut', id: string, day: string) {
  const sold = s.transfer;
  asOf(s, day, () => {
    const r = R.apply({ ...s, transfer: null }, { type, id });
    if (r.blocked) stop(r.blocked);
    Object.assign(s, r.state, { transfer: sold });
  });
}
function doRescind(s: State, id: string) {
  const c = get(s, id);
  const r = c.rescind;
  if (c.movedIn || s.today >= c.from) stop('租期已經開始，不能再解除。');
  Object.assign(c, { rescindedOn: s.today, stage: 'rescinded', endedBy: '起租前解除' });
  if (c.renewOf) delete oldOf(s, c)!.gap;
  if (r.payer === 'tenant' && r.comp) s.entries.push({ id: nid(s, 'e'), date: s.today, item: cj(`${label(s, c.units)}解除合約，${c.who}給的補償`), in: r.comp, out: 0, cat: '持有的收入', what: 'comp', units: c.units.slice(), caseId: c.id });
  doc(s, `${label(s, c.units)}解除合約紀錄`, 'case', c.id, [`承租人：${c.who}`, ...lastAsk(c, 'rescind')!.lines]);
  log(s, c, `合約解除${tell(s, c, '解除合約的紀錄')}`);
  // 沒有錢要退：當下結案
  if (!r.refund && !r.held) c.closedOn = s.today;
}
/** 紙本合約，對方確認是自己簽的：和線上簽好走同一條路（ADR-0032 決議 1）。 */
function finishSign(s: State, id: string) {
  const c = get(s, id);
  if (c.renewOf) return MORE.renewSigned(s, { id, checked: true });
  const r = R.apply(s, { type: 'signed', id });
  if (r.blocked) stop(r.blocked);
  Object.assign(s, r.state);
  signedLease(s, get(s, id));
}
function signedLease(s: State, c: Case) {
  if (c.scan) c.signedOn = c.scan.date;
  c.limitsText = R.limits(s);
  s.docs.at(-1).info = [...termLines(c), ...(c.scan ? [`檔案：${c.scan.file}`] : [])];
  log(s, c, `雙方都簽好了${tell(s, c, '簽好的合約')}`);
}
/** 把押金分成退還、抵租金、扣修理費，寫進帳裡。結清與修正共用。 */
function payOut(s: State, c: Case, all: Case[], a: any, fix = false) {
  const deps = all.flatMap((x) => depositsOf(s, x)).filter((d) => d.held);
  if (deps.some((d) => d.at === 'agent')) stop('押金還在業者那裡，要先交回給你。');
  const total = sum(deps);
  const over = giveOver(s, c, all, a, fix);
  const rent = a.rentPart ?? 0;
  const part = a.fixPart ?? 0;
  if (rent + part > total) stop(`押金只有 ${R.money(total)} 元，不能扣超過。`);
  const units = c.units.slice();
  const extra = { settle: true, ...(s.transfer ? { late: 'sold' } : {}) };
  const tail = fix ? '（修正後）' : '';
  let rest = rent;
  for (const { of, ...p } of all.flatMap((o) => dueAll(s, o).map((q) => ({ ...q, of: o })))) {
    const x = Math.min(rest, p.left);
    if (x <= 0) break;
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}${payWord(s, of, p)}，${p.from.slice(0, 7)}，從押金抵${tail}`), in: x, out: 0, cat: '持有的收入', units, caseId: of.id, period: p.key, rentOf: p.from.slice(0, 7), ...extra });
    rest -= x;
  }
  if (rest) stop(`只有 ${R.money(rent - rest)} 元租金沒收，不能抵更多。`);
  if (part) s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金扣下：${a.why}${tail}`), in: part, out: 0, cat: '持有的收入', what: 'fix', units, caseId: c.id, ...extra });
  const owed = owedAtEnd(s, c);
  if (owed && !a.owedWhy) stop(`還有 ${R.money(owed)} 元租金沒收，要寫為什麼先結清。`);
  const back = total - rent - part;
  let left = back;
  for (const d of deps) {
    const out = Math.min(left, d.amount);
    left -= out;
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}押金退還${c.who}${tail}`), in: 0, out, amount: d.amount, cat: '押金', units, caseId: d.caseId, dep: d.id, move: 'tenant' });
  }
  if (total) doc(s, `${label(s, units)}押金退還${fix ? '修正紀錄' : '證明'}`, 'case', c.id, [`承租人：${c.who}`, `押金：${R.money(total)} 元`, `退還：${R.money(back)} 元`, ...(rent ? [`抵沒付的租金：${R.money(rent)} 元`] : []), ...(part ? [`扣下：${R.money(part)} 元，${a.why}`] : [])]);
  Object.assign(c, { owedWhy: owed ? a.owedWhy : undefined, fixWhy: a.why });
  return { total, back, rent, fix: part, over };
}
/** 多收的租金（提早搬走、多付先存著的）：先抵還沒付的，剩下的退給承租人。金額得照約定改，要寫原因。 */
function giveOver(s: State, c: Case, all: Case[], a: any, fix: boolean): number {
  const plan = planOf(s, c);
  if (!plan.over) return 0;
  const back = a.overBack ?? plan.overLeft;
  if (back > plan.overLeft) stop(`多收的只有 ${R.money(plan.overLeft)} 元，不能退更多。`);
  if (back < plan.overLeft && !a.overWhy) stop('退的比多收的少，請寫為什麼。');
  const units = c.units.slice();
  const extra = { settle: true, ...(s.transfer ? { late: 'sold' } : {}) };
  const tail = fix ? '（修正後）' : '';
  let swap = plan.swap;
  let give = back;
  for (const x of plan.list) {
    const use = Math.min(x.amount, swap + give);
    const toRent = Math.min(use, swap);
    swap -= toRent;
    give -= use - toRent;
    const of = { cat: x.credit ? '要還或代收的錢' : '持有的收入', units, caseId: x.caseId, ...(x.credit ? { what: 'credit' } : { period: x.key, rentOf: x.label, what: 'overback' }), ...extra };
    if (toRent) s.entries.push({ ...of, id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}${x.credit ? '多付' : `${x.label} 多收`}的租金，拿去抵沒付的${tail}`), in: 0, out: toRent });
    if (use - toRent) s.entries.push({ ...of, id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}${x.credit ? '多付' : `${x.label} 多收`}的租金，退還${c.who}${tail}`), in: 0, out: use - toRent });
  }
  let rest = plan.swap;
  for (const { of, p } of all.flatMap((o) => dueAll(s, o).map((q) => ({ p: q, of: o })))) {
    const x = Math.min(rest, p.left);
    if (x <= 0) break;
    s.entries.push({ id: nid(s, 'e'), date: a.date, item: cj(`${label(s, units)}${payWord(s, of, p)}，${p.from.slice(0, 7)}，用多收的抵${tail}`), in: x, out: 0, cat: '持有的收入', units, caseId: of.id, period: p.key, rentOf: p.from.slice(0, 7), what: 'swap', ...extra });
    rest -= x;
  }
  return back;
}
/** 現在還能不能記請他搬走。空字串是可以。法條沒有寫幾天算馬上，所以不用天數擋，只在畫面上提醒越晚越不利。 */
export function tooLate(s: State, c: Case, day: string): string {
  if (!isDate(day)) return '';
  if (day <= c.to) return `租期到 ${c.to}，這裡記到期之後請他搬走。`;
  // 只看你自己收的：業者每個月自動代收，不代表你同意他繼續住
  return R.agreed(s, c) ? '你已經收了到期之後的租金，比較像同意他繼續住。這份合約算沒有期限，要收回請用「結束合約」。' : '';
}
/** 補登的合約旁邊一定要寫的一句。 */
export const OWN_WORD = '屋主自己填的，承租人沒確認';

/** 還沒收齊的租金合計，連同還沒結束的上一份。 */
export const owedAtEnd = (s: State, c: Case) => bundleOf(s, c).flatMap((x) => dueAll(s, x)).reduce((t, p) => t + p.left, 0);
/** 租金這一筆現在能不能改。結清之後也能改金額，合約仍是結清。過戶之後，只有過戶後補記的能改。 */
/** 五年以上或沒有期限，又沒有公證：賣掉時買方可以不接。 */
export const longTerm = (from: string, to: string): boolean => !to || to === FOREVER || to >= addMonths(from, 60);
// 自己記的賣價例外：過戶那天才知道和買賣上的對不對得上
export const canFix = (s: State, e: Entry): boolean => !s.transfer || e.late === 'sold' || isOwnPrice(e);
/** 這一筆為什麼不能在現金帳改。空字串是可以。帶進來的（租金、押金、業者記的）要回到來源那裡改。 */
export function entryLock(s: State, e: Entry): string {
  if (e.fix === 'reverse' || !live(s, e)) return '這一筆修正過了。要再改，請修正後來那一筆。';
  if (isBrought(e)) return '這一筆是從合約、委託或買賣帶進來的，要到那裡改。';
  return canFix(s, e) ? '' : '房子已經賣掉，過戶以前記的帳不能改。';
}
export const termLines = (c: Case) => [`承租人：${c.who}`, `租期：${termText(c)}`, `每月租金：${R.money(c.rent)} 元`, `押金：${c.deposit ? `${R.money(c.deposit)} 元` : '不收'}`, ...(c.early ? [`第 14 條：${EARLY[c.early as keyof typeof EARLY]}`] : [])];

/** 續約最早從哪天開始。沒有期限的合約，接在已經收過租金的那一期後面。 */
export function renewFrom(s: State, old: Case): string {
  if (!openEnded(s, old) && !staying(s, old)) return addDays(old.to, 1);
  const last = periodsOf(s, old).filter((p) => p.paid > 0 && (old.to === FOREVER || p.from > old.to)).at(-1);
  return last ? addDays(last.to, 1) : old.to === FOREVER ? (old.from < s.today ? s.today : addDays(old.from, 1)) : addDays(old.to, 1);
}
function checkRenewal(s: State, c: Case, old: Case, from: string, to: string) {
  if (openEnded(s, old) || staying(s, old)) {
    // 沒有期限的、期滿還住著的，改簽有期限的：從還沒收過租金的那一期開始
    const first = renewFrom(s, old);
    if (from < first) stop(`原本的合約租金算到 ${addDays(first, -1)}，新的最早從 ${first} 開始。`);
    if (old.to === FOREVER) {
      if (to < from) stop('結束日要在開始日之後。');
      if (from > addDays(s.today, 31)) stop(`新的合約最晚要從 ${addDays(s.today, 31)} 開始。`);
      return;
    }
  }
  if (from <= old.to) stop(`上一份租到 ${old.to}，續約最早從 ${addDays(old.to, 1)} 開始。`);
  if (to < from) stop('結束日要在開始日之後。');
  // 到期後才補簽：起租日最晚是送簽當天加 31 天（#1553）
  if (s.today > old.to && from > addDays(s.today, 31)) stop(`合約已經過期，續約最晚要從 ${addDays(s.today, 31)} 開始。`);
  const hit = s.cases.find((o: Case) => o !== c && o !== old && o.type === 'lease' && o.stage === 'signed' && !o.closedOn && share(o.units, c.units) && from <= o.to && o.from <= to);
  if (hit) stop(`和${hit.who}的合約重疊。`);
}
/** 新約起租那天，承租人就照新約住。上一份還有租金沒收時先不結束，押金也留在上一份；收齊了才結束、押金轉過去（#1557、#1558）。 */
function renewals(s: State) {
  if (s.transfer) return;
  // 一份接一份續約時，先處理最早的那一份（案件依建立的先後排）
  for (const c of s.cases.filter((x: Case) => x.renewOf && x.stage === 'signed' && x.from <= s.today && !x.rescind && !x.rescindedOn && !x.closedOn && !oldOf(s, x)!.closedOn && !oldOf(s, x)!.pursue)) {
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
    // 空檔那一段先收了整期、續約提早接上：多收的也算多付
    for (const p of periodsOf(s, old).filter((x) => x.left < 0)) {
      const base = { date: s.today, units: c.units.slice(), caseId: old.id };
      s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}${p.from.slice(0, 7)} 多收的租金，改記成多付`), in: 0, out: -p.left, cat: '持有的收入', period: p.key, rentOf: p.from.slice(0, 7), what: 'overback' });
      s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}多付的租金，先存著`), in: -p.left, out: 0, cat: '要還或代收的錢', what: 'credit' });
    }
    // 多付的租金跟著押金一起轉到續約，不會不見
    const more = creditOf(s, old);
    if (more) {
      const base = { date: s.today, cat: '要還或代收的錢', what: 'credit', units: c.units.slice() };
      s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}多付的租金，轉到續約`), in: 0, out: more, caseId: old.id });
      s.entries.push({ ...base, id: nid(s, 'e'), item: cj(`${label(s, c.units)}多付的租金，從上一份轉來`), in: more, out: 0, caseId: c.id });
      log(s, c, `多付的租金 ${R.money(more)} 元從上一份轉過來`);
    }
    Object.assign(old, { closedOn: c.from, movedOut: addDays(c.from, -1), endedBy: '續約' });
    log(s, old, '租金收齊，續約也開始了，這一份結束');
    if (deps.length) log(s, c, `押金 ${R.money(sum(deps))} 元從上一份轉過來`);
  }
}

const LOG: Record<string, (s: State, c: Case, a: any) => string> = {
  arrange: (s, c) => (c.type === 'lease' ? '開始找承租人' : '開始找業者'),
  sendSign: (_, c) => (c.byPaper ? '內容固定下來，印出來用紙本簽' : `你簽名，寄給${c.who}`),
  endMandate: (s, c, a) => `記下委託做到 ${a.lastDay}`,
};
/** 有終止紀錄又要續約時，固定的一句。 */
export const STILL_ENDING = '這份合約已經記了要結束。要續約，請先讓雙方同意撤回終止。';
/** 照規則做一步，不記歷程。 */
function step(state: State, a: any): { state: State; blocked: string } {
  const own = MORE[a.type];
  if (!own) {
    const c0 = caseOf(state, a.id);
    // 點交與結清要走這裡自己的動作：送出、等承租人確認（#1588）
    if (['handIn', 'handOut', 'noticeOut', 'close'].includes(a.type)) return { state, blocked: '要先送出點交，等承租人確認。' };
    if (a.type === 'signed' && c0?.byPaper) return { state, blocked: '紙本簽的，要先上傳，再由對方確認。' };
    // 共有人同意不夠時不能送簽：合約、續約、委託管理合約都一樣。物件標示只有租賃合約用得到（ADR-0120、#1337）
    const old0 = a.type === 'sendSign' && c0?.renewOf ? oldOf(state, c0) : undefined;
    // 有查封：合約、續約、委託都不能送簽，也不能簽成（強制執行法第 51 條）
    const seized = ['sendSign', 'signed'].includes(a.type) && !state.transfer && c0 && c0.type !== 'sale' ? seizedWhy(state) : '';
    if (seized) return { state, blocked: seized };
    // 已經說好或通知了要結束，又要續約：先讓雙方同意拿掉（民法第 263 條、第 258 條）
    if (old0?.leaveDate && state.today <= R.tenancyEnd(state, old0)) return { state, blocked: STILL_ENDING };
    const gap = a.type === 'sendSign' && !state.transfer && c0 ? consentGap(state, c0) || (c0.type === 'lease' && c0.stage === 'draft' && markGap(state).length ? `合約上還缺：${markGap(state).join('、')}。` : '') : '';
    if (gap) return { state, blocked: cj(gap) };
    // 正在等承租人確認時，買方承接與押金都先不動
    const dep = a.type === 'depositToBuyer' ? R.deposits(state).find((d: Deposit) => d.id === a.dep) : null;
    const busy = a.type === 'accept' ? c0 : dep && caseOf(state, dep.caseId);
    if (busy && waitOf(busy)) return { state, blocked: cj(`正在等${busy.who}確認，要先等到結果。`) };
    if (a.type === 'depositToBuyer' && a.date && badDay.toBuyer(state, a.date)) return { state, blocked: cj(badDay.toBuyer(state, a.date)) };
    if (a.type === 'addEntry' && a.cat === '賣出' && a.dir === 'in' && saleOf(state)) return { state, blocked: '賣價記在買賣上，不用另外記一筆。' };
    const r = R.apply(state, a);
    if (r.blocked) return { state, blocked: cj(r.blocked) };
    const s = r.state;
    if (a.type === 'addEntry' && s.transfer) s.entries.at(-1).late = 'sold';
    if (a.type === 'accept') caseOf(s, a.id).refusedOn = null;
    // 押金真的交給買方才算：哪天交、怎麼交、誰交的
    if (a.type === 'depositToBuyer') {
      Object.assign(s.entries.at(-1), { date: a.date ?? s.today, how: a.how });
      if (dep.at === 'agent') s.entries.at(-1).item = cj(`${label(s, dep.units)}押金，${holderName(state, dep)}直接交給買方`);
      log(s, saleOf(s)!, `${label(s, dep.units)}押金 ${R.money(dep.amount)} 元交給買方${a.how ? `，${a.how}` : ''}`);
    }
    if (a.type === 'clearMortgage' && saleOf(s)) log(s, saleOf(s)!, '房貸還清，抵押塗銷了');
    if (a.type === 'arrange') s.seq++; // 編號用掉了，下一件才不會拿到同一個
    const c = caseOf(s, a.id) ?? (a.type === 'arrange' ? s.cases.at(-1) : undefined);
    if (a.type === 'sendSign' && c.type === 'lease') c.byPaper = !!a.paper || !c.email;
    if (c && LOG[a.type]) log(s, c, LOG[a.type](s, c, a));
    if (a.type === 'signed' && c.type === 'lease') signedLease(s, c);
    else if (a.type === 'signed') s.docs.at(-1).info = [`業者：${c.who}`, `期間：${c.from} 到 ${c.to}`, `每月代管費：${R.money(c.fee)} 元`, `做什麼：${c.duties}`];
    return { state: s, blocked: '' };
  }
  if (sold(state, a)) return { state, blocked: SOLD_ONLY_READ };
  const s = JSON.parse(JSON.stringify(state));
  try {
    own(s, a);
    return { state: s, blocked: '' };
  } catch (e) {
    if (e instanceof Stop) return { state, blocked: cj(e.message) };
    throw e;
  }
}

/* ---------- 修正：拿掉做過的那一步 ---------- */
interface Revert {
  /** 現在能不能改，不能就 stop 寫原因。 */
  guard: (s: State, a: any) => void;
  /** 要拿掉歷程裡的哪幾步。 */
  find: (history: readonly Past[], made: (i: number, list: 'regs' | 'docs' | 'cases' | 'entries', id: string) => boolean, a: any, s: State) => number[];
}
/** 最後一次符合的那一步。 */
const lastStep = (history: readonly Past[], hit: (action: any, i: number) => boolean): number[] => {
  for (let i = history.length - 1; i >= 0; i--) if (hit(history[i].action, i)) return [i];
  return [];
};
const lastOf = (type: string, ...keys: string[]): Revert['find'] => (history, _, a) => lastStep(history, (x) => x.type === type && keys.every((k) => x[k] === a[k]));
const REVERTS: Record<string, Revert> = {
  /** 畫面上做過的任何一件：只拿掉那一件，後來做的都留著。 */
  takeBack: {
    guard(s, a) {
      const steps = batchOf(s, a.batch);
      if (!steps.length) stop('找不到當時的紀錄，撤不掉。');
      if (!steps.every((x) => UNDOABLE.has(x.action.type))) stop('這一件沒有撤銷。');
      if (steps.some((x) => x.action.type === 'transfer')) return allow(untransferBlock(s));
      // 過戶以後還能修正的（收款、押金、通知、塗銷）照樣能改回來；帳和文件要先處理過戶
      const later = (type: string) => Object.entries(REVERT_OF).some(([back, types]) => types.includes(type) && AFTER_SALE.includes(back));
      if (s.transfer && steps.some((x) => !x.before.transfer && !later(x.action.type))) stop('房子已經賣掉，過戶以前記的不能改。過戶記錯了的話，先把「記下過戶」改回來。');
    },
    find: (history, made, a, s) => {
      const list = history.flatMap((x, i) => (x.batch === a.batch ? [i] : []));
      return list.some((i) => history[i].action.type === 'transfer') ? [...new Set([...list, ...REVERTS.untransfer.find(history, made, a, s)])].sort((x, y) => x - y) : list;
    },
  },
  unuse: {
    guard(s, a) {
      const r = s.regs.find((x: any) => x.id === a.id);
      if (!r?.prev || r.replaced) stop('這一筆不能修正。');
      if (s.regs.some((x: any) => x !== r && !x.replaced && x.units.includes(r.units[0]) && Number(x.id.slice(1)) > Number(r.id.slice(1)))) stop('之後還有新的登記，請先修正後來那一筆。');
      if (s.cases.some((c: Case) => c.type === 'lease' && c.units.includes(r.units[0]) && c.movedIn && c.movedIn >= r.from && !(c.movedOut && c.movedOut <= r.from))) stop('之後已經有承租人入住，這一筆不能改。');
    },
    find: (history, made, a) => lastStep(history, (x, i) => x.type === 'use' && made(i, 'regs', a.id)),
  },
  dropDoc: {
    guard(s, a) {
      if (!s.docs.find((d: any) => d.id === a.id)?.own) stop('這份文件是辦事時產生的，不能拿掉。');
    },
    find: (history, made, a) => lastStep(history, (x, i) => x.type === 'putDoc' && made(i, 'docs', a.id)),
  },
  uncollect: {
    guard(s, a) {
      const c = get(s, a.id);
      if (c.movedOut || c.closedOn) stop('承租人已經搬走，押金要用「修正結清的金額」來改。');
      if (!R.deposits(s).some((d: Deposit) => d.caseId === c.id)) stop('沒有收過押金。');
    },
    find: (history, _, a) => lastStep(history, (x) => (x.type === 'collect' || x.type === 'addDepositAtAgent') && x.id === a.id),
  },
  unexisting: {
    guard(s, a) {
      const c = get(s, a.id);
      if (!c.paper || c.movedOut) stop('這一件不能拿掉。');
      if (s.entries.some((e: Entry) => e.caseId === c.id && e.cat !== '押金' && !R.voided(s, e))) stop('已經記過租金，要先修正那幾筆。');
      if (s.cases.some((x: Case) => x.renewOf === c.id)) stop('續約已經在辦，要先拿掉續約。');
    },
    find: (history, made, a) => lastStep(history, (x, i) => x.type === 'existing' && made(i, 'cases', a.id)),
  },
  unleave: {
    guard(s, a) {
      const c = get(s, a.id);
      if (!c.leaveDate) stop('現在沒有記要搬走。');
      if (s.today > R.tenancyEnd(s, c)) stop('租期已經滿了，不能拿掉。要繼續租，請用續約。');
      if (waitOf(c)) stop(`正在等${c.who}確認，要先等到結果或收回。`);
      if (told(c)) stop(`已經通知過${c.who}，要對方同意才能拿掉。`);
    },
    find: lastOf('leave', 'id'),
  },
  agentFix: {
    guard(s, a) {
      if (!unpaidFee(s, a.id)) stop('沒有還能修正的代管費。');
    },
    find: (history, made, a, s) => lastStep(history, (x, i) => x.type === 'agentFee' && made(i, 'entries', unpaidFee(s, a.id)!.id)),
  },
  undeliver: {
    guard(s, a) {
      if (!get(s, a.id, 'mandate').delivered?.length) stop('沒有可以拿掉的紀錄。');
    },
    find: lastOf('deliver', 'id'),
  },
  unback: {
    guard(s, a) {
      if (!get(s, a.id, 'mandate').back?.[a.key]) stop('沒有可以拿掉的紀錄。');
    },
    find: lastOf('back', 'id', 'key'),
  },
  toAgent: {
    guard(s, a) {
      const d = R.deposits(s).find((x: Deposit) => x.id === a.dep);
      if (d?.at !== 'seller' || !s.entries.some((e: Entry) => e.dep === a.dep && e.move === 'seller')) stop('這筆押金不是從業者交來的。');
    },
    find: lastOf('depositBack', 'dep'),
  },
  unendMandate: {
    guard(s, a) {
      if (mandateEnd(get(s, a.id, 'mandate')) < s.today) stop('委託已經結束了。');
    },
    // 照原本的日子結束：提早結束記過幾次就拿掉幾次
    find: (history, _, a) => history.flatMap((x, i) => (x.action.type === 'endMandate' && x.action.id === a.id ? [i] : [])),
  },
  unsell: {
    guard(s) {
      if (!saleOf(s)) stop('沒有買賣紀錄。');
      if (s.transfer) stop('已經過戶了。');
    },
    find: lastOf('sell'),
  },
  untransfer: {
    guard(s) {
      if (!s.transfer) stop('還沒過戶。');
      allow(untransferBlock(s));
    },
    // 交屋日、證明和「買方不承接」都是過戶之後的補記，過戶不算就一起拿掉（畫面的確認會寫出來）
    find: (history) => {
      const [k] = lastStep(history, (x) => x.type === 'transfer');
      return k === undefined ? [] : [k, ...history.flatMap((x, i) => (i > k && ['handover', 'proof', 'refuse'].includes(x.action.type) ? [i] : []))];
    },
  },
  unBuyer: {
    guard(s, a) {
      if (R.deposits(s).find((x: Deposit) => x.id === a.dep)?.at !== 'buyer') stop('這筆押金沒有交給買方。');
    },
    find: lastOf('depositToBuyer', 'dep'),
  },
  unrefuse: {
    guard(s, a) {
      const c = get(s, a.id);
      if (!c.refusedOn || c.closedOn) stop('沒有可以拿掉的紀錄。');
    },
    find: lastOf('refuse', 'id'),
  },
  unnotify: {
    guard(s) {
      if (!s.notified) stop('還沒有通知紀錄。');
    },
    find: lastOf('notify'),
  },
  unclear: {
    guard(s) {
      if (!s.mortgageCleared) stop('還沒記過抵押塗銷。');
    },
    find: lastOf('clearMortgage'),
  },
};
export const batchOf = (s: State, batch: number): Past[] => (s.history ?? []).filter((x: Past) => x.batch === batch);
const unpaidFee = (s: State, id: string): Entry | undefined => agentEntries(s, get(s, id, 'mandate')).filter((x: Entry) => x.feeOf && !x.settledOn).at(-1);
/** 搬走要對方同意才拿得掉的那條路，不走 REVERTS。 */
const revertOf = (a: any): Revert | undefined => (a.type === 'unleave' && (a.told || a.file) ? undefined : REVERTS[a.type]);
const sold = (s: State, a: any) => s.transfer && !AFTER_SALE.includes(a.type) && !sentBefore(s, a);
const SOLD_ONLY_READ = '房子已經賣掉，這裡只能看。';

/** 這個修正現在為什麼不能按。只看眼前的狀態；後面有沒有哪一步要靠它，按下去才算。 */
function guardOf(state: State, a: any, r: Revert): string {
  if (sold(state, a)) return SOLD_ONLY_READ;
  try {
    r.guard(state, a);
    return '';
  } catch (e) {
    if (e instanceof Stop) return cj(e.message);
    throw e;
  }
}
/** 撤不掉時，說出是後來的哪一筆。 */
function needed(by: Past, after: State): string {
  const a = by.action;
  if (a.type === 'goto') return `這一筆撤不掉：之後時間已經往後走到 ${a.to}，那段時間的帳是照這一筆算的。`;
  const said = after.cases.flatMap((c: Case) => (c.log ?? []).slice(by.before.cases.find((o: Case) => o.id === c.id)?.log?.length ?? 0))[0]?.text;
  const name = a.type === 'putDoc' ? `放了文件「${a.name}」` : (said ?? by.say ?? '另一筆紀錄');
  const can = UNDOABLE.has(a.type) || Object.values(REVERT_OF).some((types) => types.includes(a.type));
  return `這一筆撤不掉：之後還記了「${name}」，那一筆要靠這一筆。${can ? '請先撤掉那一筆。' : '那一筆沒有撤銷，所以這一筆要留著。'}`;
}
function undo(state: State, a: any, r: Revert): { state: State; blocked: string } {
  const why = guardOf(state, a, r);
  if (why) return { state, blocked: why };
  const { history = [], ...now } = state;
  const made = (i: number, list: 'regs' | 'docs' | 'cases' | 'entries', id: string) => {
    const has = (s: State) => s[list].some((x: { id: string }) => x.id === id);
    return !has(history[i].before) && has(history[i + 1]?.before ?? now);
  };
  const targets = r.find(history, made, a, state);
  if (!targets.length) return { state, blocked: a.type === 'uncollect' ? '這筆押金是補登合約時一起記的。要改，用「修正：這份合約填錯了」。' : '找不到當時的紀錄，撤不掉。' };
  const result = without(history, now, targets, step);
  return 'state' in result ? { state: result.state, blocked: '' } : { state, blocked: cj(needed(result.blockedBy, result.after)) };
}

/** 規則認得的每一種動作。撤銷的通用測試照這份清單分類，多一種沒分類就失敗。 */
export const actionTypes = (): string[] => [...new Set([...Object.keys(MORE), ...Object.keys(REVERTS), ...R.actions])];
/** 做一個動作。擋下時 state 不變，blocked 是給人看的原因。做成的記進歷程，撤銷與修正從那裡回去。 */
export function act(state: State, a: any): { state: State; blocked: string } {
  const revert = revertOf(a);
  if (revert) return undo(state, a, revert);
  const { history = [], ...before } = state;
  const r = step(before, a);
  if (r.blocked) return { state, blocked: r.blocked };
  return { state: { ...r.state, history: [...history, { action: a, before }] }, blocked: '' };
}
