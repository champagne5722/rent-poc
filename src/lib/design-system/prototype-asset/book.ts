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
export function book(s: State) {
  const rows: Entry[] = s.entries.filter((e: Entry) => e.in || e.out);
  // 賣價只記在買賣上。過戶之後帳上這一列從那裡讀，不另外存一筆
  const sale = s.cases.find((c: any) => c.type === 'sale');
  if (s.transfer && sale?.price) rows.push({ id: 'price', date: s.transfer.date, item: '賣價', in: sale.price, out: 0, cat: '賣出', what: 'price', units: s.units.map((u: any) => u.id), caseId: null, late: 'sold' });
  const unpaid = unpaidFees(s);
  const real = rows.filter((e) => !R.voided(s, e) && e.cat !== '押金' && !unpaid.has(e.id));
  const net = (cat: string) => real.filter((e) => e.cat === cat).reduce((t, e) => t + e.in - e.out, 0);
  const income = net('持有的收入');
  const out = (cat: string) => 0 - net(cat);
  const expense = out('持有的支出');
  const agent = out('付給業者');
  const price = real.filter((e) => e.cat === '賣出').reduce((t, e) => t + e.in, 0);
  const bought = out('買進');
  return {
    rows,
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
    upTo: rows.length ? rows.map((e) => e.date).sort().at(-1)! : null,
  };
}
