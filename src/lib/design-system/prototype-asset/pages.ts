import type { PrototypeTemplateProps, Situations } from '@/components/reui/templates/PrototypeTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { PROTOTYPE_MARK, prototypeHref, prototypeShell } from '../prototype-cases';
import { assetHomeView } from './asset-view';
import { assetDocsView } from './docs-view';
import { ENTRY_SITUATIONS, entryPage, type EntryPage, type EntrySituation } from './entry-form';
import { assetMattersView } from './matters-view';
import { assetMoneyView, isPeriod } from './money-view';
import { assetSaleView } from './sale-view';
import { OWNER_NAME } from './seeds';
import { dateSkips, initial, run, type StartKey, type Store } from './store';
import { ASSET_DOCS_HREF, ASSET_ENTRY_HREF, ASSET_HOME_HREF, ASSET_MATTERS_HREF, ASSET_MONEY_HREF, ASSET_SALE_HREF, VIEWS, type Ui } from './ui';
import { backMenu } from './undo';
import type { PageView } from './view';

// 資產這一組原型（#1709 主頁與賣掉這棟；#1834 現金帳、記一筆、文件、正在辦的事）：網址參數、可以切換的狀況、每種狀況的起點資料。
// 排法、內容與數字照使用者 2026-12-29 看過的「兩頁樣本」。假資料，不讀資料庫，操作只留在這個分頁的記憶體裡。

/** 內容照區塊排的頁。記一筆是表單，另外算（assetEntry）。 */
export type AssetViewPage = 'home' | 'sale' | 'money' | 'docs' | 'matters';
export type AssetPage = AssetViewPage | 'entry';

export const ASSET_STARTS = ['managed', 'renting', 'soon', 'none', 'waiting', 'sold'] as const;
export const ASSET_SITUATIONS = ['normal', 'empty', 'long', 'loading', 'error'] as const;
const LATER = ['0', '1', '2'] as const;
type Start = (typeof ASSET_STARTS)[number];
export const ASSET_ENTRY_SITUATIONS = [...ASSET_SITUATIONS.filter((x) => x !== 'empty'), 'invalid', 'submitting', 'failed'] as const;
type Situation = (typeof ASSET_SITUATIONS)[number] | EntrySituation;
const isEntryOnly = (state: Situation): state is EntrySituation => state in ENTRY_SITUATIONS;

export interface AssetParams {
  start: Start;
  state: Situation;
  /** 從起點往後過了幾個月。 */
  later: (typeof LATER)[number];
  tab?: string;
  /** 記一筆：要修正的是哪一筆。 */
  fix?: string;
  /** 現金帳：只看哪一年或哪一個月。沒寫是持有至今。 */
  period?: string;
}

const START_LABELS: Record<Start, string> = { managed: '代管中', renting: '出租中', soon: '合約快到期', none: '沒有待辦', waiting: '等過戶', sold: '已過戶' };
const SITUATION_LABELS: Record<Situation, string> = { normal: '一般', empty: '沒有資料', long: '資料很長', loading: '載入中', error: '載入失敗', ...ENTRY_SITUATIONS };
const LATER_LABELS = { 0: '起點當天', 1: '過一個月', 2: '過兩個月' } as const;

const pick = <T extends string>(allowed: readonly T[], value: unknown): T | undefined => {
  const one = Array.isArray(value) ? value[0] : value;
  return allowed.find((a) => a === one);
};
/** 網址參數轉成一種組合。不認得的值用預設。過戶之後沒有接下來的日子可以過，固定是當天。 */
export function assetParams(raw: Partial<Record<keyof AssetParams, unknown>>): AssetParams {
  const start = pick(ASSET_STARTS, raw.start) ?? 'managed';
  const one = (x: unknown) => (Array.isArray(x) ? x[0] : x);
  const text = (x: unknown) => (typeof one(x) === 'string' ? (one(x) as string) : undefined);
  return { start, state: pick<Situation>([...ASSET_SITUATIONS, ...ASSET_ENTRY_SITUATIONS], raw.state) ?? 'normal', later: start === 'sold' ? '0' : (pick(LATER, raw.later) ?? '0'), tab: text(raw.tab), ...(isPeriod(text(raw.period)) ? { period: text(raw.period) } : {}), ...(text(raw.fix) ? { fix: text(raw.fix) } : {}) };
}

const BASE: Record<AssetPage, string> = { home: ASSET_HOME_HREF, sale: ASSET_SALE_HREF, money: ASSET_MONEY_HREF, entry: ASSET_ENTRY_HREF, docs: ASSET_DOCS_HREF, matters: ASSET_MATTERS_HREF };
/** 這個網址是哪一頁。不是這一組原型的頁時沒有。 */
export const assetPageAt = (href: string): AssetPage | undefined => (Object.keys(BASE) as AssetPage[]).find((page) => BASE[page] === href.split('?')[0]);
const queryOf = (page: AssetPage, p: Omit<AssetParams, 'tab' | 'fix' | 'period'>): string => {
  const query = new URLSearchParams({ start: p.start });
  if (p.later !== '0') query.set('later', p.later);
  // 欄位錯誤、送出中、送出失敗只有表單有，不帶到別頁
  if (p.state !== 'normal' && (page === 'entry' || !isEntryOnly(p.state))) query.set('state', p.state);
  return query.toString();
};
export const assetPageHref = (page: AssetPage, p: Omit<AssetParams, 'tab' | 'fix' | 'period'>): string => `${BASE[page]}?${queryOf(page, p)}`;

/**
 * 規則檔寫的網址補上現在看的是哪一個起點：到另一頁或回來時，才是同一棟、同一份紀錄。
 * 還沒做的頁（properties/house/…）沒有網址參數可以用，把起點寫進路徑，那一頁才知道要回到哪裡。
 */
const HOUSE_ROOT = prototypeHref('/properties/house');
export function assetLink(href: string, p: AssetParams): string {
  const page = assetPageAt(href);
  // 規則檔自己寫的參數（例如 fix）接在起點後面
  if (page) return [assetPageHref(page, p), href.split('?')[1]].filter(Boolean).join('&');
  return href.startsWith(`${HOUSE_ROOT}/`) ? `${HOUSE_ROOT}-${[p.start, p.later, p.state].join('-')}${href.slice(HOUSE_ROOT.length)}` : href;
}
/** 上面那種路徑的第一段轉回資產主頁的網址。不是這種路徑時回 null。 */
export function assetHomeOf(segment: string): string | null {
  const [root, start, later, state] = segment.split('-');
  return root === 'house' ? assetPageHref('home', assetParams({ start, later, state })) : null;
}

/** 這一種組合從哪一份資料開始。「沒有資料」是剛登錄好、什麼都還沒記的那一棟；「資料很長」是 10 個單位、名稱與地址很長的那一棟。 */
export const storeKeyOf = (p: AssetParams): string => (p.state === 'empty' || p.state === 'long' ? p.state : `${p.start}-${p.later}`);
export function startStore(p: AssetParams): Store {
  if (p.state === 'empty') return initial('fresh');
  // many、none 是樣本原本就有、不放在切換列上的兩份資料
  if (p.state === 'long') return initial('many' as StartKey);
  if (p.start === 'sold') return transferred();
  let store = initial(p.start as StartKey);
  // 中間到期的租金照樣本的預設，當作都收到了
  for (let i = 0; i < Number(p.later); i++) store = { ...(dateSkips(store.state).find((x) => x.label.includes('過一個月'))?.go(store) ?? store), notice: '', rewind: null };
  return store;
}
/** 已過戶：從「等過戶」按下「記下過戶」，日期用當天。樣本要自己按，這裡多一個起點，直接看得到過戶之後的樣子。 */
function transferred(): Store {
  const before = initial('waiting');
  const r = run(before, [{ type: 'transfer', date: before.state.today }]);
  if (r.blocked) throw new Error(r.blocked);
  return r.store;
}

const VIEW: Record<AssetViewPage, (ui: Ui, p?: Pick<AssetParams, 'period'>) => PageView> = { home: assetHomeView, sale: assetSaleView, money: (ui, p) => assetMoneyView(ui, p?.period), docs: assetDocsView, matters: assetMattersView };
export function assetView(page: AssetViewPage, ui: Ui, p?: Pick<AssetParams, 'period'>): PageView {
  const view = VIEW[page](ui, p);
  return { ...view, menu: [...view.menu, ...backMenu(ui)] };
}
/** 記一筆那一頁的標題與表單。 */
export const assetEntry = (ui: Ui, p: AssetParams): EntryPage => entryPage(ui, { fix: p.fix, situation: isEntryOnly(p.state) ? p.state : undefined, long: p.state === 'long', money: ASSET_MONEY_HREF, link: (href) => assetLink(href, p) });

/** 側欄寫看的人自己：屋主本人，不是代管業者（#1834）。其他原型仍用業者的示範身分。 */
export function assetShell(): ReturnType<typeof prototypeShell> {
  return { ...prototypeShell('properties'), org: OWNER_NAME, user: { name: OWNER_NAME, org: '屋主' } };
}

/** 原型的外框：標示、側欄、上一層與切換列。onReselect：再按一次目前的起點或狀況，就重新開始。 */
export function assetPrototype(page: AssetPage, p: AssetParams, today: string, homeTitle: string, onReselect: () => void): Omit<PrototypeTemplateProps, 'title'> {
  const starts = { start: p.start, state: 'normal', later: '0' } as const;
  const own = p.state === 'normal' || isEntryOnly(p.state);
  const dated = own && p.start !== 'sold';
  const situations: Situations[] = [
    { label: '從哪裡開始', showLabel: true, current: own ? p.start : '', onReselect, options: ASSET_STARTS.map((id) => ({ id, label: START_LABELS[id], href: assetPageHref(page, { ...starts, start: id }) })) },
    ...(dated ? [{ label: `今天是 ${today}`, showLabel: true, current: p.later, onReselect, options: LATER.map((id) => ({ id, label: LATER_LABELS[id], href: assetPageHref(page, { ...starts, later: id }) })) }] : []),
    { label: '狀況', showLabel: true, current: p.state, onReselect, options: (page === 'entry' ? ASSET_ENTRY_SITUATIONS : ASSET_SITUATIONS).map((id) => ({ id, label: SITUATION_LABELS[id], href: assetPageHref(page, { ...starts, state: id }) })) },
  ];
  return {
    // 換日期不是把時間往後撥：是打開另一份資料，要先講
    mark: dated ? { ...PROTOTYPE_MARK, note: `${PROTOTYPE_MARK.note}換「今天是」會打開同一個起點的另一份快照，這一份記的不會帶過去。` } : PROTOTYPE_MARK,
    shell: assetShell(),
    parent: page === 'home' ? { label: NAV_LABEL.properties, href: prototypeHref('/properties') } : page === 'entry' ? { label: VIEWS.money, href: assetPageHref('money', p) } : { label: homeTitle, href: assetPageHref('home', p) },
    situations,
  };
}

/** 載入中與載入失敗。 */
export function assetState(page: AssetPage, p: AssetParams): NonNullable<PrototypeTemplateProps['detail']>['state'] {
  if (p.state === 'loading') return { kind: 'loading' };
  if (p.state === 'error') return { kind: 'error', text: '資產讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。', retry: { label: '重新載入', href: assetPageHref(page, { ...p, state: 'normal' }) } };
  return undefined;
}
