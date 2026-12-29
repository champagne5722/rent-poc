// 錢怎麼照天數分、多收的怎麼退。純函式。條號見 laws.ts。
import { R, addDays, bundleOf, caseOf, daysBetween, dueAll, periodsOf, waitOf, type Case, type Entry, type Period, type State } from './owner-rules';

const live = (s: State, e: Entry) => !R.voided(s, e);
const days = (a: string, b: string) => daysBetween(a, b) + 1;

/** 承租人多付、先存著的租金：還沒抵、還沒退、還沒交給買方的。 */
export const creditOf = (s: State, c: Case): number => s.entries.filter((e: Entry) => e.caseId === c.id && e.what === 'credit' && !e.period && live(s, e)).reduce((t: number, e: Entry) => t + e.in - e.out, 0);

export interface Over {
  caseId: string;
  key: string;
  /** 哪一期，例如 2027-12。 */
  label: string;
  amount: number;
  /** 怎麼算的，例如「15 天／31 天」。 */
  how: string;
  credit?: boolean;
}
/** 搬走之後，多收了哪幾期、多少。算到搬走那天，當天算承租人的（民法第 454 條、第 179 條）。 */
export function overOf(s: State, c: Case): Over[] {
  const out: Over[] = [];
  for (const x of bundleOf(s, c)) {
    if (x.movedOut) {
      const ps = periodsOf(s, x);
      for (const p of ps.filter((q) => q.left < 0)) {
        const full = addDays(nextMonth(p.from), -1);
        out.push({ caseId: x.id, key: p.key, label: p.from.slice(0, 7), amount: -p.left, how: `${days(p.to, full) - 1} 天／${days(p.from, full)} 天` });
      }
      // 整期都在搬走之後的：全部退
      const known = new Set(ps.map((p) => p.key));
      const gone = new Map<string, number>();
      for (const e of s.entries.filter((y: Entry) => y.caseId === x.id && y.period && !known.has(y.period) && live(s, y))) gone.set(e.period, (gone.get(e.period) ?? 0) + e.in - e.out);
      for (const [key, amount] of gone) if (amount > 0) out.push({ caseId: x.id, key, label: key.replace('gap-', '').slice(0, 7), amount, how: '搬走之後的，整期退' });
    }
    const credit = creditOf(s, x);
    if (credit > 0) out.push({ caseId: x.id, key: 'credit', label: '', amount: credit, how: '多付、先存著的', credit: true });
  }
  return out;
}
const nextMonth = (d: string) => {
  const [y, m, day] = d.split('-').map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(day, last))).toISOString().slice(0, 10);
};
/** 結清時多收的租金怎麼用：先抵還沒付的，剩下的退。 */
export function planOf(s: State, c: Case) {
  const list = overOf(s, c);
  const over = list.reduce((t, x) => t + x.amount, 0);
  const owed = bundleOf(s, c).flatMap((x) => dueAll(s, x)).reduce((t, p) => t + p.left, 0);
  const swap = Math.min(over, owed);
  return { list, over, owed, swap, overLeft: over - swap, owedLeft: owed - swap };
}

/** 結清時已經退了多少多收的租金。修正金額時帶回來。 */
export const settledOver = (s: State, c: Case): number => s.entries.filter((e: Entry) => bundleOf(s, c).some((x) => x.id === e.caseId) && e.settle && e.out && (e.what === 'overback' || e.what === 'credit') && !e.item.includes('拿去抵') && live(s, e)).reduce((t: number, e: Entry) => t + e.out, 0);
export interface Split {
  id: string;
  caseId: string;
  units: string[];
  /** 哪一期，例如 2027-03。 */
  label: string;
  from: string;
  to: string;
  paid: number;
  /** 買方幾天、這一期共幾天。 */
  theirs: number;
  total: number;
  /** 照天數算，買方那一份。 */
  buyer: number;
  /** 已經記下交給買方多少。 */
  given: number;
  /** 還沒分的。 */
  left: number;
}
/** 分錢的那一天：交屋日，沒填就用登記完成日。當天算買方的（民法第 373 條）。 */
export const splitDay = (s: State): string => s.transfer.handover || s.transfer.date;
/** 月中過戶：賣方已經收的租金，跨過交屋日的那幾期。 */
// 搬走點交送出去、還在等確認的先不列：確認了就由你和承租人照天數退，不必分給買方
/** 這一份合約的租金要不要和買方分。 */
const crosses = (s: State, x: Case, at: string): boolean => x.type === 'lease' && x.stage === 'signed' && !!x.movedIn && !(x.movedOut && x.movedOut < at) && !x.refusedOn && !((waitOf(x, 'out')?.day ?? at) < at);
/** 這一期共幾天、買方幾天。還沒收和已經收的用同一個算法。 */
function cutAt(p: Period, at: string) {
  const total = days(p.from, p.to);
  const theirs = p.from >= at ? total : days(at, p.to);
  return { total, theirs };
}
/** 還沒收到的這一期，收齊之後照天數怎麼分。不用分的回 null。 */
export function shareOf(s: State, c: Case, p: Period): { theirs: number; total: number; buyer: number; mine: number } | null {
  if (!s.transfer) return null;
  const at = splitDay(s);
  if (!crosses(s, c, at) || p.to < at) return null;
  const { total, theirs } = cutAt(p, at);
  const buyer = Math.round(((p.amount - p.waived) * theirs) / total);
  return { theirs, total, buyer, mine: p.amount - p.waived - buyer };
}
export function splitsOf(s: State): Split[] {
  if (!s.transfer) return [];
  const at = splitDay(s);
  const out: Split[] = [];
  for (const c of s.cases.filter((x: Case) => crosses(s, x, at))) {
    for (const p of periodsOf(s, c).filter((q) => q.paid > 0 && q.to >= at)) {
      const { total, theirs } = cutAt(p, at);
      const id = `${c.id}/${p.key}`;
      const done = s.entries.filter((e: Entry) => e.what === 'split' && e.splitOf === id && live(s, e));
      const buyer = Math.round((Math.min(p.paid, p.amount) * theirs) / total);
      out.push({ id, caseId: c.id, units: c.units.slice(), label: p.from.slice(0, 7), from: p.from, to: p.to, paid: p.paid, theirs, total, buyer, given: done.reduce((t: number, e: Entry) => t + e.out, 0), left: buyer - done.reduce((t: number, e: Entry) => t + e.base, 0) });
    }
  }
  return out;
}
/** 過戶後要和買方交代的多付租金：合約由買方承接的才交過去。 */
export const buyerCredits = (s: State): { c: Case; amount: number }[] =>
  s.transfer ? s.cases.filter((c: Case) => c.type === 'lease' && !c.closedOn && !c.movedOut && !c.refusedOn && creditOf(s, c) > 0 && R.landlord(s, c) === R.BUYER).map((c: Case) => ({ c: caseOf(s, c.id), amount: creditOf(s, c) })) : [];
