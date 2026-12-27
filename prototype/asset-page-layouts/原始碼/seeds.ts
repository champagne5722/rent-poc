// 起始假資料，全部是假的。欄位的形狀照規則模組（asset-lifecycle 的 rules 段落）。
// 畫面上只用 house。one 與 twelve 只給截圖用：網址加 ?data=one 或 ?data=twelve。
import { AssetRules as R } from 'virtual:rules';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const TODAY = '2027-02-01';

type Lease = [unit: string, who: string, from: string, to: string, rent: number, more?: object];

function make(asset: object, units: { id: string; name: string; floor: number }[]) {
  const s: any = { asset, units, today: TODAY, wording: 'unregistered', regs: [], cases: [], entries: [], docs: [{ id: 'deed', name: '權狀', on: 'asset' }, { id: 'fire', name: '火險保單', on: 'asset' }], transfer: null, mortgageCleared: null, notified: null, seq: 100 };
  let n = 0;
  const all = units.map((u) => u.id);
  // 203 這種只有數字的名稱，後面接中文時空一格
  const nameOf = (id: string) => units.find((u) => u.id === id)!.name.replace(/\d$/, '$& ');
  const entry = (date: string, item: string, amt: number, cat: string, on: string[], caseId: string | null = null, more: object = {}) =>
    s.entries.push({ id: `e${++n}`, date, item, in: amt > 0 ? amt : 0, out: amt < 0 ? -amt : 0, cat, units: on, caseId, ...more });
  const doc = (name: string, on: string, onId: string, date: string) => s.docs.push({ id: `doc${++n}`, name, on, onId, date });
  /** 已經簽好的租約，連同押金、每月租金與文件。months 是只記最近幾個月的租金。 */
  const lease = ([u, who, from, to, rent, more]: Lease, months = 12) => {
    const id = `L${++n}`;
    const c: any = { id, type: 'lease', units: [u], stage: 'signed', who, from, to, rent, deposit: rent * 2, notarized: false, signedOn: R.addDays(from, -10), movedIn: from, ...more };
    s.cases.push(c);
    doc(`${nameOf(u)}租約`, 'case', id, c.signedOn);
    if (!c.movedIn) return c;
    doc(`${nameOf(u)}點交紀錄`, 'case', id, from);
    entry(from, `${nameOf(u)}押金`, c.deposit, '押金', [u], id, { dep: `P${id}`, holder: 'seller' });
    const end = c.movedOut ?? TODAY;
    const paid: string[] = [];
    for (let y = +from.slice(0, 4), m = +from.slice(5, 7); ; m === 12 ? ((y += 1), (m = 1)) : (m += 1)) {
      const day = `${y}-${String(m).padStart(2, '0')}-10`;
      if (day > end) break;
      if (day >= from) paid.push(day);
    }
    for (const day of paid.slice(-months)) entry(day, `${nameOf(u)}租金`, rent, '租金', [u], id);
    if (c.closedOn) s.entries.push({ id: `e${++n}`, date: c.closedOn, item: `${nameOf(u)}押金退還${who}`, in: 0, out: c.deposit, amount: c.deposit, cat: '押金', units: [u], caseId: id, dep: `P${id}`, move: 'tenant' });
    return c;
  };
  const reg = (kind: string, u: string, from: string, to: string | null = null, who = '') => s.regs.push({ id: `r${++n}`, kind, units: [u], who, from, to, ...(kind === 'lend' ? { leftOn: to } : {}) });
  return { s, all, entry, doc, lease, reg };
}

const left = (on: string) => ({ movedOut: on, closedOn: on });

/** 四層透天：1 樓自己住，2、3 樓沒有人用，4 樓租約剩 27 天。 */
function house() {
  const { s, all, entry, doc, lease, reg } = make({ name: '四層透天', note: '一張權狀，連土地。', word: '層' }, [1, 2, 3, 4].map((f) => ({ id: `u${f}`, name: `${f} 樓`, floor: f })));
  reg('self', 'u1', '2020-03-01');
  reg('lend', 'u2', '2026-01-01', '2027-01-15', '弟弟');
  reg('empty', 'u2', '2027-01-16');
  lease(['u3', '林小姐', '2025-12-01', '2026-11-30', 22000, left('2026-11-30')]);
  s.cases.push({ id: 'M3', type: 'mandate', units: ['u3'], stage: 'signed', who: '安心代管', from: '2025-12-01', to: '2026-11-30', fee: 2000, duties: '收租、修繕、點交', signedOn: '2025-11-20' });
  doc('3 樓委託契約', 'case', 'M3', '2025-11-20');
  lease(['u4', '王先生', '2026-03-01', '2027-02-28', 20000]);
  entry('2026-05-20', '房屋稅', -8400, '稅', all);
  entry('2026-11-18', '修水塔', -12000, '修繕', all);
  entry('2026-12-15', '3 樓重新粉刷', -9000, '修繕', ['u3']);
  entry('2026-12-15', '3 樓代管費，最後一期', -2000, '代管費', ['u3'], 'M3');
  return s;
}

/** 只有一個單位的公寓，沒有人用。 */
function one() {
  const { s, all, entry, lease } = make({ name: '三房公寓', note: '一張權狀，連土地。', word: '間' }, [{ id: 'u1', name: '整間', floor: 1 }]);
  lease(['u1', '許小姐', '2026-01-01', '2026-12-31', 25000, left('2026-12-31')]);
  entry('2026-05-20', '房屋稅', -5200, '稅', all);
  return s;
}

/** 十二個單位的整棟套房：三間沒有人用、一間自己用、兩間快到期、一間正在辦出租。 */
function twelve() {
  const units = [1, 2, 3, 4].flatMap((f) => [1, 2, 3].map((r) => ({ id: `u${f}0${r}`, name: `${f}0${r}`, floor: f })));
  const { s, all, entry, lease, reg } = make({ name: '整棟套房', note: '一張權狀，連土地。', word: '間' }, units);
  reg('self', 'u101', '2022-05-01');
  reg('empty', 'u102', '2026-12-20');
  reg('empty', 'u202', '2027-01-10');
  reg('empty', 'u203', '2026-11-16');
  reg('empty', 'u402', '2027-01-25');
  const list: Lease[] = [
    ['u103', '黃小姐', '2026-08-01', '2027-07-31', 9000],
    ['u201', '李先生', '2026-10-01', '2027-09-30', 9500],
    ['u301', '張小姐', '2026-03-01', '2027-02-28', 9500],
    ['u302', '吳先生', '2026-06-15', '2027-06-14', 9000],
    ['u303', '蔡小姐', '2026-09-01', '2027-08-31', 9800],
    ['u401', '鄭先生', '2026-07-01', '2027-06-30', 9500],
    ['u403', '謝小姐', '2026-03-16', '2027-03-15', 9800],
    ['u202', '郭先生', '2027-02-05', '2028-02-04', 9500, { movedIn: null, signedOn: '2027-01-30' }],
  ];
  list.forEach((l) => lease(l, 3));
  entry('2026-05-20', '房屋稅', -21000, '稅', all);
  entry('2027-01-08', '換走道燈', -3600, '修繕', all);
  return s;
}

const SEEDS: Record<string, () => any> = { house, one, twelve };
export const seed = () => (SEEDS[new URLSearchParams(window.location.search).get('data') ?? ''] ?? house)();
