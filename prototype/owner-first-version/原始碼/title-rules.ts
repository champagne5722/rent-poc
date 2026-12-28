// 不動產登記：謄本上寫了什麼，和它怎麼影響出租、代管、過戶。純函式，不碰畫面、不讀時鐘。
// 用詞與規則照 GLOSSARY（所有權部、登記標示、應有部分）與 ADR-0028、0031、0120。
// 抵押與查封是 #1586 的規格。條號集中在 laws.ts。

/* eslint-disable @typescript-eslint/no-explicit-any */
type State = any;
type Case = any;

/** 單獨所有、分別共有、公同共有。 */
export type Hold = 'sole' | 'common' | 'joint';
export interface Owner {
  /** 登記次序。 */
  order: string;
  /** 遮罩過的名字：第二類謄本本來就看不到全名。 */
  name: string;
  num: number;
  den: number;
  me?: boolean;
  /** 登記日期與原因，只給自己那一列。 */
  on?: string;
  cause?: string;
}
export interface Limit {
  kind: 'mortgage' | 'seizure';
  who: string;
  on: string;
}
export interface Title {
  file: string;
  printedOn: string;
  checkedOn: string;
  hold: Hold;
  owners: Owner[];
  limits: Limit[];
}
export const HOLD: Record<Hold, string> = { sole: '單獨所有', common: '分別共有', joint: '公同共有' };
export const LIMIT: Record<Limit['kind'], string> = { mortgage: '抵押', seizure: '查封' };

/* ---------- 應有部分 ---------- */
export interface Share {
  num: number;
  den: number;
}
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
export const sumShare = (list: readonly Share[]): Share =>
  list.reduce((t, x) => {
    const num = t.num * x.den + x.num * t.den;
    const den = t.den * x.den;
    const g = gcd(num, den) || 1;
    return { num: num / g, den: den / g };
  }, { num: 0, den: 1 });
export const shareText = (x: Share) => (x.num === x.den ? '全部' : `${x.den} 分之 ${x.num}`);

/* ---------- 誰的、有什麼限制 ---------- */
export const mineOf = (t: Title): Owner => t.owners.find((o) => o.me)!;
export const shared = (s: State): boolean => !!s.title && s.title.hold !== 'sole';
export function holderText(s: State): string {
  const t: Title = s.title;
  if (!shared(s)) return '你一個人的';
  const n = t.owners.length - 1;
  return t.hold === 'joint' ? `你和其他 ${n} 人公同共有` : `你和其他 ${n} 人共有，你有 ${shareText(mineOf(t))}`;
}
export const seizureOf = (s: State): Limit | undefined => s.title?.limits.find((x: Limit) => x.kind === 'seizure');
export const mortgageOf = (s: State): Limit | undefined => s.title?.limits.find((x: Limit) => x.kind === 'mortgage');
/** 謄本印出來超過幾個月就提醒重新申請。法律沒有寫期限，這是設定值。 */
export const COPY_MONTHS = 3;
const later = (d: string, months: number) => {
  const [y, m, day] = d.split('-').map(Number);
  const last = new Date(Date.UTC(y, m - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
};
export const oldDate = (printed: string, today: string) => later(printed, COPY_MONTHS) < today;
/** 現在這一份謄本太舊時的一句話。空字串是還不舊。只提醒，不擋。 */
export const oldCopy = (s: State): string => (s.title && !s.transfer && oldDate(s.title.printedOn, s.today) ? `這份謄本是 ${s.title.printedOn} 印的，超過 ${COPY_MONTHS} 個月。房子有沒有抵押、查封或換人，可能已經不同。建議重新申請一份上傳。仍可繼續。` : '');
/** 有查封時不能簽新的約（租約、續約、委託）。法院准許的文件核對過才例外。 */
export const seizedWhy = (s: State): string => (seizureOf(s) && s.court?.stage !== 'ok' ? '這間房子被法院查封。現在不能簽新的租約、續約或委託：這樣做對債權人無效，還可能觸犯刑法。法院有准許的話，請上傳法院的文件；查封塗銷了，請上傳新謄本。' : '');
/** 原本的約怎麼辦，一句話。 */
export const SEIZED_KEEP = '原本的租約可以照常履行。如果收到法院扣押租金的命令，請照命令辦。';
/** 有抵押時，簽租約以前要告訴承租人的事。 */
export const mortgageTell = (s: State): string => (mortgageOf(s) && !(s.mortgageCleared && s.mortgageCleared <= s.today) ? '這間房子有抵押。可以出租，但如果之後被拍賣，抵押以後簽的租約（含續約）可能被法院解除。租約的「他項權利」會寫「有」，請讓承租人知道。' : '');
export const titleNo = (a: any) => `${a.town}${a.section} ${a.buildNo}${a.branchNo ? `-${a.branchNo}` : ''} 建號`;

/* ---------- 核對的結果。產品由平台營運者照謄本記，原型用快轉挑一種 ---------- */
export type Result = 'plain' | 'mortgage' | 'seizure' | 'half' | 'most' | 'third' | 'joint';
export const RESULT: Record<Result, string> = {
  plain: '你單獨所有，沒有抵押',
  mortgage: '你單獨所有，有房貸抵押',
  seizure: '你單獨所有，有查封',
  half: '兩人共有，你有 2 分之 1',
  most: '兩人共有，你有 4 分之 3',
  third: '三人共有，每人 3 分之 1',
  joint: '三人公同共有',
};
const daysBefore = (d: string, n: number) => new Date(Date.parse(d) - n * 864e5).toISOString().slice(0, 10);
const me = (num: number, den: number, cause: string, on = '2015-06-18'): Owner => ({ order: '0001', name: '陳＊＊', num, den, me: true, on, cause });
const other = (i: number, num: number, den: number): Owner => ({ order: `000${i + 1}`, name: ['陳＊＊', '李＊＊'][i - 1], num, den });
export function titleOf(result: Result, copy: { file: string; gotOn: string }, today: string): Title {
  const owners: Record<Result, Owner[]> = {
    plain: [me(1, 1, '買賣')],
    mortgage: [me(1, 1, '買賣')],
    seizure: [me(1, 1, '買賣')],
    half: [me(1, 2, '繼承'), other(1, 1, 2)],
    most: [me(3, 4, '買賣'), other(1, 1, 4)],
    third: [me(1, 3, '繼承'), other(1, 1, 3), other(2, 1, 3)],
    joint: [me(1, 1, '繼承'), other(1, 1, 1), other(2, 1, 1)],
  };
  const limits: Limit[] = result === 'mortgage' ? [{ kind: 'mortgage', who: '示範銀行', on: '2015-06-18' }] : result === 'seizure' ? [{ kind: 'seizure', who: '地方法院', on: daysBefore(copy.gotOn, 20) }] : [];
  return { file: copy.file, printedOn: copy.gotOn, checkedOn: today, hold: result === 'joint' ? 'joint' : ['half', 'most', 'third'].includes(result) ? 'common' : 'sole', owners: owners[result], limits };
}
/** 換新謄本時，新的這一份寫了什麼。 */
export type Change = 'same' | 'clear' | 'seized' | 'shared' | 'sole' | 'sold';
export const CHANGE: Record<Change, string> = { same: '內容沒有變', clear: '抵押和查封都塗銷了', seized: '多了查封', shared: '你把一半給了別人，變成兩人共有', sole: '其他人的都給了你，變成單獨所有', sold: '已經登記給買方了' };
export const changesFor = (s: State): Change[] => {
  const t: Title = s.title;
  return ['same', ...(t.limits.length ? ['clear'] : []), ...(seizureOf(s) ? [] : ['seized']), shared(s) ? 'sole' : 'shared', ...(seizureOf(s) && s.cases.some((c: Case) => c.type === 'sale') ? ['sold'] : [])] as Change[];
};
export function nextTitle(s: State, change: Change): Title {
  const old: Title = s.title;
  const copy = s.recheck;
  const base = { ...old, file: copy.file, printedOn: copy.gotOn, checkedOn: s.today };
  // 屋主記過抵押已塗銷，而且比新謄本早：新謄本上就沒有了
  const limits = old.limits.filter((x) => !(x.kind === 'mortgage' && s.mortgageCleared && s.mortgageCleared <= copy.gotOn));
  if (change === 'clear') return { ...base, limits: [] };
  if (change === 'seized') return { ...base, limits: [...limits, { kind: 'seizure', who: '地方法院', on: copy.gotOn }] };
  if (change === 'shared') return { ...base, limits, hold: 'common', owners: [{ ...mineOf(old), num: 1, den: 2 }, { order: '0002', name: '李＊＊', num: 1, den: 2 }] };
  if (change === 'sole') return { ...base, limits, hold: 'sole', owners: [{ ...mineOf(old), num: 1, den: 1 }] };
  return { ...base, limits };
}

/* ---------- 沒通過的兩種原因（正式系統的兩句話，src/lib/ownership/messages.ts） ---------- */
export type Fail = 'number' | 'name';
export const FAIL: Record<Fail, { short: string; text: string }> = {
  number: { short: '建號不符', text: '建號和你的謄本不符，請修正。' },
  name: { short: '所有權人不符', text: '謄本上登記的所有權人，和你填的不同。請換成相符的謄本，或改成謄本上的名字。' },
};

/* ---------- 共有的房子，出租與代管要誰同意（ADR-0031 決議 8、GLOSSARY「共有人同意門檻」） ---------- */
export interface Consent {
  id: string;
  /** 涵蓋哪幾位：登記次序加名字。換了新謄本對不上的，就不再算。 */
  rows: string[];
  file: string;
  kind: string;
  on: string;
  stage: 'review' | 'ok' | 'back';
}
export const rowKey = (o: Owner) => `${o.order} ${o.name}`;
export const others = (s: State): Owner[] => (shared(s) ? s.title.owners.filter((o: Owner) => !o.me) : []);
export const consentsOf = (c: Case): Consent[] => c.consents ?? [];
export const pendingConsent = (c: Case) => consentsOf(c).find((x) => x.stage === 'review');
export function agreedOf(s: State, c: Case) {
  const t: Title = s.title;
  const ok = new Set(consentsOf(c).filter((x) => x.stage === 'ok').flatMap((x) => x.rows));
  const yes = t.owners.filter((o) => o.me || ok.has(rowKey(o)));
  const people = yes.length;
  const all = t.owners.length;
  const share = sumShare(yes);
  // 嚴格大於：剛好一半、剛好三分之二都不算
  const met = t.hold === 'sole' || (t.hold === 'joint' ? people === all : (people * 2 > all && share.num * 2 > share.den) || share.num * 3 > share.den * 2);
  return { yes, people, all, share, met };
}
export const consentRule = (s: State) => (s.title.hold === 'joint' ? '公同共有的房子，出租或委託代管要每一位共有人都同意。' : '共有的房子，出租或委託代管要人數和應有部分都過半，或應有部分超過 3 分之 2。');
export const consentCount = (s: State, c: Case) => {
  const { people, all, share } = agreedOf(s, c);
  return `${all} 人裡有 ${people} 人同意${s.title.hold === 'joint' ? '' : `，應有部分合計 ${shareText(share)}`}`;
};
/* ---------- 共有的房子賣掉整間（土地法第 34 條之 1）：只記錄與提醒，不擋記過戶 ---------- */
export interface SaleShare {
  rows: string[];
  file?: string;
  /** 哪一天書面通知其他共有人。 */
  notice?: string;
}
export function saleShareOf(s: State) {
  const x: SaleShare = s.saleShare ?? { rows: [] };
  const all: Owner[] = s.title.owners;
  const yes = all.filter((o) => o.me || x.rows.includes(rowKey(o)));
  const share = sumShare(yes);
  // 人數和應有部分都要過半；應有部分超過 3 分之 2 就不看人數。公同共有也照這個比例，但先問地政士
  const met = (yes.length * 2 > all.length && share.num * 2 > share.den) || share.num * 3 > share.den * 2 || yes.length === all.length;
  return { yes, met, notice: x.notice, file: x.file, text: `${all.length} 人裡有 ${yes.length} 人同意賣${s.title.hold === 'joint' ? '' : `，應有部分合計 ${shareText(share)}`}` };
}
/* ---------- 房屋標示：簽租約以前要補齊哪幾項（src/lib/premises-mark/missing.ts、ADR-0120） ---------- */
/** 段在登錄時就填了；有門牌，所以不用房屋稅籍編號。附屬建物與共有部分得不填。 */
export function markGap(s: State): string[] {
  const m = s.mark ?? {};
  const out: string[] = [];
  const has = (k: string) => !!String(m[k] ?? '').trim();
  if (!has('lotNos')) out.push('坐落地號');
  if (!has('area')) out.push('專有部分面積');
  if (!has('floors')) out.push('各層面積');
  if (!has('use')) out.push('主要用途');
  if (!has('parking')) out.push('有沒有車位');
  if (m.parking === '有') {
    const cars = Number(m.cars);
    const motos = Number(m.motos);
    if (!has('cars') || !has('motos') || !(cars + motos)) out.push('車位個數');
    if (cars > 0 && !['carLevel', 'carFloor', 'carKind', 'carNo'].every(has)) out.push('汽車停車位的位置');
    if (motos > 0 && !['motoFloor', 'motoNo'].every(has)) out.push('機車停車位的位置');
  }
  return out;
}

/** 為什麼還不能送簽。空字串是可以。 */
export const consentGap = (s: State, c: Case): string => (!shared(s) || agreedOf(s, c).met ? '' : `${consentRule(s)}現在 ${consentCount(s, c)}，還不夠。`);
