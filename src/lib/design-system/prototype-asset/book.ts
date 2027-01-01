// 收支帳的類別與兩個數字（#1587）。純函式。
import { AssetRules as R } from './rules';

/* eslint-disable @typescript-eslint/no-explicit-any */
type State = any;
type Entry = any;
export interface Cat {
  name: string;
  /** 選類別時的一句話。 */
  hint: string;
  dir: 'in' | 'out' | 'both';
}
export const BOOK_CATS: readonly Cat[] = [
  { name: '持有的支出', hint: '房屋稅、地價稅、社區管理費、保險、房貸利息，和把東西修回原樣的錢。', dir: 'out' },
  { name: '改良', hint: '讓房子變好、能用超過兩年的，像裝修、換管線。只是修回原樣，選「持有的支出」。', dir: 'out' },
  { name: '買進', hint: '買這間房子花的錢：買價、契稅、代書費、仲介費。', dir: 'out' },
  { name: '付給業者', hint: '付給代管或仲介業者的費用。業者自己記過的，不用再記。', dir: 'out' },
  { name: '持有的收入', hint: '保險理賠、違約金這類收入。租金會從合約自動帶進來，不用再記。', dir: 'in' },
  { name: '賣出', hint: '賣價，和賣房子花的費用，像仲介費。', dir: 'both' },
  { name: '土地增值稅', hint: '賣房子時繳的土地增值稅。', dir: 'out' },
  { name: '要還或代收的錢', hint: '不是你賺的也不是你花的，像代收水電、貸款入帳、房貸本金。不算進收益。', dir: 'both' },
  { name: '其他', hint: '遺產稅、贈與稅，和放不進上面的。不算進收益。', dir: 'both' },
];
export const catsFor = (dir: string) => BOOK_CATS.filter((c) => c.dir === 'both' || c.dir === dir);
/** 押金在規則裡自成一類，畫面上照 #1587 叫「要還或代收的錢」。 */
export const catOf = (e: Entry): string => (e.cat === '押金' ? '要還或代收的錢' : e.cat);

/** 業者記了代管費，但代收的租金不夠扣、你也還沒付：錢還沒出去，不算進收支。 */
export function unpaidFees(s: State): Set<string> {
  const out = new Set<string>();
  const open: Entry[] = s.entries.filter((e: Entry) => e.mandateId && !e.settledOn && !R.voided(s, e));
  for (const id of new Set(open.map((e) => e.mandateId))) {
    let rent = open.filter((e) => e.mandateId === id && e.in).reduce((t, e) => t + e.in, 0);
    for (const e of open.filter((x) => x.mandateId === id && x.feeOf)) {
      if (e.out > rent) out.add(e.id);
      else rent -= e.out;
    }
  }
  return out;
}

/* ---------- 同一筆錢只算一次（#1587 的護欄） ---------- */
/** 從合約、委託、押金或買賣帶進來的，不是自己在現金帳記的。 */
export const isBrought = (e: Entry): boolean => !!(e.dep || e.period || e.settle || e.mandateId || e.by === 'agent' || e.what);
/** 自己記的賣價：賣出、收到的錢。 */
export const isOwnPrice = (e: Entry): boolean => !isBrought(e) && e.cat === '賣出' && !!e.in;
/** 帶進來的一筆錢。業者代收再交來的，一次交的合計也是一筆。 */
export interface Brought {
  text: string;
  in: number;
  out: number;
  cat: string;
  units: readonly string[];
  /** 哪幾個月。賣價一棟只有一筆，不看月份。 */
  months?: readonly string[];
  /** 由現金帳的哪幾列組成。 */
  of: readonly string[];
  who?: string;
}
const monthOf = (day: string) => day.slice(0, 7);
function broughtOf(s: State, rows: readonly Entry[]): Brought[] {
  const live = rows.filter((e) => isBrought(e) && !R.voided(s, e));
  const one = live.map((e): Brought => ({ text: e.item, in: e.in, out: e.out, cat: catOf(e), units: e.units, months: e.what === 'price' ? undefined : [monthOf(e.date), e.rentOf, e.feeOf].filter(Boolean), of: [e.id], who: e.mandateId && s.cases.find((c: any) => c.id === e.mandateId)?.who }));
  // 業者代收的租金扣掉代管費才交來：交過的每一次，和還沒交的那一次
  const paid = s.cases.filter((c: any) => c.type === 'mandate').flatMap((m: any): Brought[] => {
    const mine = live.filter((e) => e.mandateId === m.id);
    const times: { on: string; list: Entry[] }[] = [...(m.delivered ?? []).map((d: any) => ({ on: d.on, list: mine.filter((e) => d.ids.includes(e.id)) })), { on: s.today, list: mine.filter((e) => !e.settledOn) }];
    return times
      .flatMap(({ on, list }) => {
        const months = [...new Set(list.map((e) => e.rentOf || e.feeOf || monthOf(e.date)))];
        return [list, ...(months.length > 1 ? months.map((month) => list.filter((e) => (e.rentOf || e.feeOf || monthOf(e.date)) === month)) : [])].map((part) => ({ on, list: part }));
      })
      .filter((x) => x.list.length > 1)
      .map(({ on, list }) => ({ on, list, net: list.reduce((t, e) => t + e.in - e.out, 0) }))
      .map(({ on, list, net }) => ({ text: `${m.who}代收租金扣掉代管費後的交付，不是另一筆收支`, in: Math.max(0, net), out: Math.max(0, -net), cat: net < 0 ? '付給業者' : '持有的收入', units: [...new Set<string>((list.some((e) => e.in) ? list.filter((e) => e.in) : list).flatMap((e) => e.units))], months: [...new Set([monthOf(on), ...list.map((e) => monthOf(e.date))])], of: list.map((e) => e.id), who: m.who }));
  });
  return [...one, ...paid];
}
/**
 * 自己記的哪幾筆，其實已經帶進來了：收付、金額、類別、單位、月份都一樣才算同一筆；屋主說不是的不算。
 * 一組來源只對得上一筆手記；個別租金、代管費和交付淨額各是一組，即使來源有交集。
 * 所以同月真的另外收到同樣金額，第二筆照算。金額不同的不在這裡，兩筆都算。
 */
export function sameOf(s: State, rows: readonly Entry[]): Map<string, Brought> {
  const out = new Map<string, Brought>();
  const all = broughtOf(s, rows);
  const used = new Set<string>();
  for (const e of rows.filter((x) => !isBrought(x) && !x.apart && !R.voided(s, x))) {
    const key = (b: Brought) => JSON.stringify([...b.of].sort());
    const fit = all.filter((b) => b.in === e.in && b.out === e.out && b.cat === catOf(e) && (b.of.length > 1 ? b.units.every((u) => e.units.includes(u)) : b.units.some((u) => e.units.includes(u))) && (!b.months || b.months.includes(monthOf(e.date))) && !used.has(key(b)));
    // 有好幾筆都像時：說明裡寫了業者或單位、記在同一個單位的先
    const near = (b: Brought) => (b.who && (e.item.includes(b.who) || /代管|業者/.test(e.item)) ? 4 : 0) + (b.of.length > 1 && /交/.test(e.item) ? 2 : 0) + (b.units.join() === e.units.join() || b.units.some((u) => e.item.replace(/ /g, '').includes(s.units.find((x: any) => x.id === u)?.name.replace(/ /g, ''))) ? 1 : 0);
    const best = [...fit].sort((a, b) => near(b) - near(a))[0];
    if (!best) continue;
    out.set(e.id, best);
    used.add(key(best));
  }
  return out;
}
/** 自己記的賣價和買賣上的不同：不知道是不是同一筆，兩筆都留著，由屋主決定。 */
export function priceGaps(s: State): Entry[] {
  const price = s.cases.find((c: any) => c.type === 'sale')?.price;
  return price ? s.entries.filter((e: Entry) => isOwnPrice(e) && !e.apart && e.in !== price && !R.voided(s, e)) : [];
}

/** period：只看哪一年（2027）或哪一個月（2027-01）。沒寫是持有至今。 */
export function book(s: State, period = '') {
  const every: Entry[] = s.entries.filter((e: Entry) => e.in || e.out);
  // 賣價只記在買賣上。過戶之後帳上這一列從那裡讀，不另外存一筆
  const sale = s.cases.find((c: any) => c.type === 'sale');
  if (s.transfer && sale?.price) every.push({ id: 'price', date: s.transfer.date, item: '賣價', in: sale.price, out: 0, cat: '賣出', what: 'price', units: s.units.map((u: any) => u.id), caseId: null, late: 'sold' });
  const unpaid = unpaidFees(s);
  // 是不是同一筆、付了沒，看整本帳；期間只決定列哪幾筆
  const same = sameOf(s, every);
  const rows = every.filter((e) => e.date.startsWith(period));
  const real = rows.filter((e) => !R.voided(s, e) && e.cat !== '押金' && !unpaid.has(e.id) && !same.has(e.id));
  const net = (cat: string) => real.filter((e) => e.cat === cat).reduce((t, e) => t + e.in - e.out, 0);
  const income = net('持有的收入');
  const out = (cat: string) => 0 - net(cat);
  const expense = out('持有的支出');
  const agent = out('付給業者');
  const price = real.filter((e) => e.cat === '賣出').reduce((t, e) => t + e.in, 0);
  const bought = out('買進');
  return {
    rows,
    /** 自己記的、其實已經帶進來的那幾筆，不算進任何合計。 */
    same,
    /** 還沒付給業者的代管費。不扣收益。 */
    unpaid: rows.filter((e) => unpaid.has(e.id)).reduce((t, e) => t + e.out, 0),
    income,
    expense,
    agent,
    /** 持有期間的收益。不是稅額。 */
    left: income - expense - agent,
    /** 有沒有任何一筆收支。只有押金不算，不顯示 0。 */
    none: !real.length,
    /** 賣掉的獲利。沒有賣出時沒有這個數字；少記賣價或買價就算不出來。 */
    sale: s.transfer || price ? { price, bought, better: out('改良'), fee: price - net('賣出'), tax: out('土地增值稅'), profit: net('賣出') + net('買進') + net('改良') + net('土地增值稅'), lack: [...(price ? [] : ['賣價']), ...(bought ? [] : ['買價'])] } : null,
    /** 整本帳記到哪一天。 */
    upTo: every.length ? every.map((e) => e.date).sort().at(-1)! : null,
  };
}
