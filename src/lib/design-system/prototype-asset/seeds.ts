// 起點的假資料：每一個起點都是從「從頭」一步一步走出來的，用的是畫面上同一套動作，所以帳、押金、文件一定對得起來。
import { R, act, addDays, dueOf, waitOf, type State } from './owner-rules';

/* eslint-disable @typescript-eslint/no-explicit-any */
export const empty = (today: string): State => ({ asset: null, units: [], today, wording: 'unregistered', regs: [], cases: [], entries: [], docs: [], transfer: null, title: null, titles: [], recheck: null, mark: null, mortgageCleared: null, notified: null, seq: 100 });

function play(today: string) {
  let s = empty(today);
  const p = {
    get s() {
      return s;
    },
    do(type: string, a: object = {}) {
      const r = act(s, { type, ...a });
      if (r.blocked) throw new Error(`起點資料 ${type}：${r.blocked}`);
      s = r.state;
      return p;
    },
    /** 到那一天，到期該收的租金當天都記下來。 */
    to: (day: string): any => (day > s.today ? p.do('goto', { to: day, auto: true }).paid() : p),
    paid() {
      for (const c of s.cases.filter((x: any) => x.type === 'lease')) for (const due of dueOf(s, c)) p.do('rent', { id: c.id, period: due.key, date: s.today, amount: due.left });
      return p;
    },
    lease(unit: string, who: string, from: string, to: string, rent: number, holder?: 'agent') {
      const id = `L${unit}`;
      p.do('arrange', { kind: 'lease', units: [unit], id }).do('terms', { id, who, from, to, rent, deposit: rent * 2, email: 'tenant@example.com', early: 'yes' }).do('sendSign', { id }).to(addDays(from, -5)).do('signed', { id });
      p.to(from);
      if (holder) p.do('addDepositAtAgent', { id });
      else p.do('collect', { id, date: from });
      return p.hand(id, 'in', from, holder && '安心代管').paid();
    },
    /** 送出點交，承租人當天從連結確認。 */
    hand(id: string, kind: 'in' | 'out', date: string, by?: string) {
      p.do('handSend', { id, kind, date, by, meter: kind === 'in' ? '1204' : '3380' });
      if (!waitOf(s.cases.find((c: any) => c.id === id))) throw new Error('起點資料：點交沒有送出');
      return p.do('confirm', { id, how: 'link' });
    },
    cost: (date: string, item: string, amount: number, cat: string, file?: string) => p.do('addEntry', { date, item, amount, cat, dir: 'out', units: s.units.map((u: any) => u.id), file }),
  };
  return p;
}
type Play = ReturnType<typeof play>;

const HOUSE = { name: '四層透天', address: '台北市大安區和平東路二段 100 號', count: 4, file: '登記謄本.pdf', city: '台北市', town: '大安區', section: '示範段一小段', buildNo: '1234', branchNo: '', claim: '陳先生' };
/** 看這一組原型的人：屋主本人（側欄左上角）。 */
export const OWNER_NAME = HOUSE.claim;
const MARK = { lotNos: '56', area: '248.6', floors: '一層到四層，每層 62.15', use: '住家用', annex: '陽台 18.4', common: '', parking: '沒有' };
const registered = (day: string) => play(day).do('submit', { ...HOUSE, gotOn: addDays(day, -1) }).to(addDays(day, 3)).do('approve', { result: 'mortgage' });
const settled = (p: Play) => p.do('mark', { mark: MARK }).do('use', { unit: 'u1', kind: 'self' }).do('use', { unit: 'u2', kind: 'lend', who: '弟弟', to: '2027-12-31', file: '借用合約.pdf' });

export const START_LABEL = { begin: '從頭', fresh: '剛登錄', renting: '出租中', soon: '合約快到期', managed: '代管中', sale: '準備賣', waiting: '等過戶' } as const;
export type StartKey = keyof typeof START_LABEL;

const SEEDS: Record<StartKey, () => State> = {
  begin: () => empty('2026-12-28'),
  fresh: () => registered('2026-12-25').s,
  renting: () =>
    settled(registered('2026-05-05'))
      .to('2026-05-12')
      .cost('2026-05-12', '房屋稅', 8400, '持有的支出', '房屋稅繳款書.pdf')
      .lease('u3', '林小姐', '2026-07-01', '2027-06-30', 22000)
      .lease('u4', '王先生', '2026-08-15', '2027-08-14', 20000)
      .to('2026-11-18')
      .cost('2026-11-18', '修水塔', 12000, '持有的支出', '修水塔發票.jpg')
      // 停在收租日當天，3 樓這一期還沒記
      .do('goto', { to: '2027-01-01', auto: true }).s,
  soon: () =>
    settled(registered('2026-01-05'))
      .lease('u4', '王先生', '2026-03-01', '2027-02-28', 20000)
      .to('2026-05-12')
      .cost('2026-05-12', '房屋稅', 8400, '持有的支出', '房屋稅繳款書.pdf')
      .lease('u3', '林小姐', '2026-07-01', '2027-06-30', 22000)
      .to('2027-02-01').s,
  managed: () => managed().s,
  sale: () => managed().s,
  waiting: () => waiting().s,
};
/** 3 樓交給安心代管，押金在業者手上；4 樓自己管。 */
function managed() {
  const p = settled(registered('2026-01-05')).lease('u4', '王先生', '2026-03-01', '2027-08-31', 20000).to('2026-05-12').cost('2026-05-12', '房屋稅', 8400, '持有的支出', '房屋稅繳款書.pdf').to('2026-06-20');
  const id = 'M3';
  p.do('arrange', { kind: 'mandate', units: ['u3'], id }).do('agree', { id, who: '安心代管' }).do('fillTerms', { id, from: '2026-07-01', to: '2027-06-30', fee: 2000 }).do('sendSign', { id }).do('signed', { id });
  p.lease('u3', '林小姐', '2026-07-01', '2027-06-30', 22000, 'agent');
  // 代管費由業者每個月 5 日自己記，記完把代收的錢交來。最後一個月記了、還沒交
  p.to('2026-07-05').do('agentFee', { id });
  for (const d of ['2026-08-05', '2026-09-05', '2026-10-05', '2026-11-05', '2026-12-05']) p.to(d).do('agentFee', { id }).do('deliver', { id, date: d });
  return p.to('2027-01-05').do('agentFee', { id }).to('2027-01-10');
}

/** 兩頁樣本用：代管中那一棟簽了買賣合約，辦掉四件（押金拿回來、代收的租金收回、決定代管到哪天、通知承租人），還剩三件。 */
function waiting() {
  const p = managed().do('sell', { id: 'S1', date: '2027-01-10', price: 46800000 });
  const dep = R.deposits(p.s).find((d: any) => d.caseId === 'Lu3');
  // 都在簽約當天辦，和在畫面上一顆一顆按出來的結果相同
  return p.do('depositBack', { dep: dep.id }).do('back', { id: 'M3', key: 'deposit' }).do('deliver', { id: 'M3', date: '2027-01-10' }).do('endMandate', { id: 'M3', lastDay: '2027-01-31' }).do('notify');
}

/**
 * 只給截圖與畫面檢查用的幾個極端狀況，不放在最下面那一條。用 window.__START__ 打開。
 * many：10 個單位、每個月都有帳，名字 36 個字、地址 34 個字。後面五個單位有名稱很長的合約與委託，其他空著。none：代管中，把業者交來的錢記好之後，沒有待辦。
 * 一樣是用畫面上同一套動作走出來的。
 */
const EXTRA: Record<string, () => State> = {
  many: () => {
    const p = play('2026-01-05').do('submit', { ...HOUSE, name: '大安區和平東路二段一百號整棟透天連同後棟增建與頂樓加蓋的那一間', address: '台北市大安區和平東路二段 100 號（含後棟增建、地下室與頂樓加蓋）', count: 10, gotOn: '2026-01-04' }).to('2026-01-08').do('approve', { result: 'mortgage' }).do('mark', { mark: MARK });
    for (let i = 1; i <= 10; i++) p.do('use', { unit: `u${i}`, kind: 'empty' });
    // 每個月都有帳，其中一筆的說明很長：看很多筆、很長的字（#1834）
    for (let m = 1; m <= 12; m++) {
      const day = `2026-${String(m).padStart(2, '0')}-20`;
      p.to(day).cost(day, `${m} 月社區管理費`, 3200, '持有的支出', `管理費單據 ${m} 月.pdf`).cost(day, `${m} 月公共水電`, 860 + m, '持有的支出');
    }
    p.to('2027-01-10').cost('2027-01-05', '頂樓加蓋與後棟增建之間的伸縮縫防水重做，含鷹架、清運與三個月後回來補第二次的材料費', 128000, '持有的支出', '頂樓防水工程估價單與請款單（含第二次補料、鷹架租金與清運費用明細）掃描檔.pdf');
    // 正在辦的事：一份涵蓋三個單位、對方名稱很長的合約，一份委託，一份還在等對方簽名的（#1835）
    const lease = { rent: 68000, deposit: 136000, email: 'tenant@example.com', early: 'yes' };
    const long = '和平東路國際商務聯合會計師事務所台北第二辦公室';
    p.do('arrange', { kind: 'lease', units: ['u7', 'u8', 'u9'], id: 'Lu7' }).do('terms', { ...lease, id: 'Lu7', who: long, from: '2027-01-10', to: '2029-01-09' }).do('sendSign', { id: 'Lu7' }).do('signed', { id: 'Lu7' }).do('collect', { id: 'Lu7', date: '2027-01-10' }).hand('Lu7', 'in', '2027-01-10').paid();
    p.do('arrange', { kind: 'mandate', units: ['u6'], id: 'M6' }).do('agree', { id: 'M6', who: '大安文山信義聯合不動產租賃住宅管理顧問' }).do('fillTerms', { id: 'M6', from: '2027-01-10', to: '2028-01-09', fee: 2000 }).do('sendSign', { id: 'M6' }).do('signed', { id: 'M6' });
    p.do('arrange', { kind: 'lease', units: ['u10'], id: 'Lu10' }).do('terms', { ...lease, id: 'Lu10', who: '陳林美惠與陳志明（共同承租）', from: '2027-02-01', to: '2029-01-31' }).do('sendSign', { id: 'Lu10' });
    return p.s;
  },
  none: () => managed().do('deliver', { id: 'M3', date: '2027-01-10' }).s,
};
export const seed = (key: StartKey) => (SEEDS[key] ?? EXTRA[key])();
