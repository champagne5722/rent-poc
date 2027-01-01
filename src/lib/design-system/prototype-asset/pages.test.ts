import { describe, expect, it } from 'vitest';
import { ASSET_STARTS, assetHomeOf, assetLink, assetPageHref, assetParams, assetView, startStore, type AssetViewPage } from './pages';
import { book, run, type Store } from './store';
import type { Ui } from './ui';
import type { Block, PageView } from './view';

// 資產主頁與賣掉這棟的數字（#1709）。金額照使用者看過的「兩頁樣本」，一個都不能變：這裡的值逐一從樣本的畫面抄下來。

const uiOf = (store: Store): Ui => ({ store, s: store.state, set: () => undefined, act: () => '', save: () => '', move: () => undefined, open: () => undefined });
const viewOf = (page: AssetViewPage, start: string, later = '0'): PageView => assetView(page, uiOf(startStore(assetParams({ start, later }))));
const flat = (text: string | undefined) => text?.replace(/\u00a0/g, ' ');
const table = (view: PageView, tab: string, name: string) => view.tabs.find((t) => t.key === tab)?.blocks.find((b): b is Extract<Block, { kind: 'table' }> => b.kind === 'table' && b.name === name);

describe('起點與網址', () => {
  it('不認得的參數用預設；連到另一頁時帶著同一個起點', () => {
    expect(assetParams({ start: 'x', state: 'y', later: '9' })).toEqual({ start: 'managed', state: 'normal', later: '0', tab: undefined });
    const p = assetParams({ start: 'waiting', later: '1' });
    expect(assetLink(assetPageHref('sale', p).split('?')[0], p)).toBe(assetPageHref('sale', p));
  });
  it('連到還沒做的頁時，起點寫進路徑，回得到同一個起點的資產主頁', () => {
    const p = assetParams({ start: 'renting', later: '2' });
    const to = assetLink('/settings/design-system/prototypes/properties/house/title', p);
    expect(to).toBe('/settings/design-system/prototypes/properties/house-renting-2-normal/title');
    expect(assetHomeOf(to.split('/')[5])).toBe(assetPageHref('home', p));
    expect(assetHomeOf('asset-6')).toBeNull();
  });
  it('每個起點、每一頁都算得出內容', () => {
    for (const start of ASSET_STARTS) for (const page of ['home', 'sale'] as const) for (const later of ['0', '1', '2']) expect(viewOf(page, start, later).tabs.length).toBeGreaterThan(1);
  });
});

/** 從樣本的畫面抄下來的數字。[頁首金額, 旁邊補的一句, 收入, 支出, 待辦件數, 要知道的押金, 文件份數, 賣掉頁的待辦件數] */
const SAMPLE: Record<string, readonly (string | number | undefined)[]> = {
  managed: ['351,600 元', '其中 20,000 元還在安心代管那裡', '374,000 元', '− 22,400 元', '1 件', '保管押金 84,000 元', 9, '7 件'],
  renting: ['211,600 元', undefined, '232,000 元', '− 20,400 元', '1 件', '保管押金 84,000 元', 9, '5 件'],
  soon: ['407,600 元', undefined, '416,000 元', '− 8,400 元', '1 件', '保管押金 84,000 元', 8, '4 件'],
  none: ['351,600 元', undefined, '374,000 元', '− 22,400 元', undefined, '保管押金 84,000 元', 9, '6 件'],
  waiting: ['351,600 元', undefined, '374,000 元', '− 22,400 元', '1 件', '保管押金 84,000 元', 11, '還有 3 件，辦好 2 件'],
};
const blockOf = <K extends Block['kind']>(view: PageView, kind: K) => view.main.find((b): b is Extract<Block, { kind: K }> => b.kind === kind);

describe('數字和樣本相同', () => {
  it.each(Object.entries(SAMPLE))('%s', (start, expected) => {
    const home = viewOf('home', start);
    const ledger = table(home, 'money', 'ledger');
    expect([
      flat(home.figure?.value),
      flat(home.figure?.note),
      flat(ledger?.rows[0].cells[1] as string),
      flat(ledger?.rows[1].cells[1] as string),
      blockOf(home, 'todo')?.count,
      flat(blockOf(home, 'heeds')?.items.find((h) => h.id === 'deposit')?.lead),
      home.tabs.find((t) => t.key === 'docs')?.count,
      blockOf(viewOf('sale', start), 'todo')?.count,
    ]).toEqual(expected);
    // 頁首和現金帳是同一個數字
    expect(ledger?.footer?.[1]).toBe(home.figure?.value);
  });
  it('賣價與每一筆押金', () => {
    const sale = viewOf('sale', 'waiting');
    expect(flat(sale.figure?.value)).toBe('46,800,000 元');
    expect(table(sale, 'deposits', 'deposits')?.rows.map((r) => [r.cells[1], flat(r.cells[3] as string)])).toEqual([
      ['林小姐', '44,000 元'],
      ['王先生', '40,000 元'],
    ]);
  });
  it('每月租金', () => {
    expect(blockOf(viewOf('home', 'managed'), 'table')?.rows.map((r) => flat(r.cells[2] as string))).toEqual(['', '', '22,000 元', '20,000 元']);
  });
});

describe('頁面的規則', () => {
  it('主頁的順序是待辦、單位、要知道，頁籤在後面', () => {
    expect(viewOf('home', 'managed').main.map((b) => ('title' in b ? b.title : b.kind))).toEqual(['待辦', '單位', '要知道']);
  });
  it('頁籤 2 到 6 個，名稱 2 到 6 個字', () => {
    for (const start of ASSET_STARTS)
      for (const page of ['home', 'sale'] as const) {
        const { tabs } = viewOf(page, start);
        expect(tabs.length).toBeGreaterThanOrEqual(2);
        expect(tabs.length).toBeLessThanOrEqual(6);
        for (const tab of tabs) expect(tab.label).toMatch(/^.{2,6}$/);
      }
  });
  it('一頁至多一顆主要按鈕：有「下一步」那一塊時，待辦第一件不再放', () => {
    for (const start of ASSET_STARTS)
      for (const page of ['home', 'sale'] as const) {
        const view = viewOf(page, start);
        const lead = blockOf(view, 'lead')?.lead.main;
        if (lead) expect(blockOf(view, 'todo')?.hero, `${start} ${page}`).toBe(false);
      }
  });
  it('金額的欄位都靠右', () => {
    for (const start of ASSET_STARTS)
      for (const page of ['home', 'sale'] as const)
        for (const b of [...viewOf(page, start).main, ...viewOf(page, start).tabs.flatMap((t) => t.blocks)])
          if (b.kind === 'table') b.columns.forEach((c, i) => expect(!!c.right, `${start} ${page} ${c.label}`).toBe(b.rows.some((r) => typeof r.cells[i] === 'string' && /元$/.test(r.cells[i] as string)) || c.label === '每月租金'));
  });
});

describe('賣價只有一個來源', () => {
  const act = (store: Store, actions: object[]) => {
    const r = run(store, actions);
    expect(r.blocked).toBe('');
    return r.store;
  };
  /** 頁首、現金帳、買賣合約三處看到的賣價。 */
  const prices = (store: Store) => {
    const view = assetView('sale', uiOf(store));
    const doc = table(view, 'docs', 'docs')?.rows.find((r) => r.name === '整棟買賣合約');
    return [flat(view.figure?.value), book(store.state).rows.filter((e) => e.cat === '賣出').map((e) => e.in), flat(doc?.acts?.main?.ask?.().lines?.[0])];
  };
  const waiting = () => startStore(assetParams({ start: 'waiting' }));
  const managed = () => startStore(assetParams({ start: 'managed' }));

  it('過戶時改價，三處一起變', () => {
    const store = waiting();
    expect(prices(store)).toEqual(['46,800,000 元', [], '賣價：46,800,000 元']);
    expect(prices(act(store, [{ type: 'transfer', date: store.state.today, price: 47000000 }]))).toEqual(['47,000,000 元', [47000000], '賣價：47,000,000 元']);
  });
  it('簽約時沒填、過戶才填，三處都有', () => {
    const store = managed();
    const signed = act(store, [{ type: 'sell', date: store.state.today }]);
    expect(prices(signed)).toEqual([undefined, [], '賣價：還沒填']);
    expect(prices(act(signed, [{ type: 'transfer', date: store.state.today, price: 47000000 }]))).toEqual(['47,000,000 元', [47000000], '賣價：47,000,000 元']);
  });
  it('賣價不能另外記一筆', () => {
    const store = waiting();
    expect(run(store, [{ type: 'addEntry', date: store.state.today, amount: 1, cat: '賣出', dir: 'in', units: ['u1'] }]).blocked).toContain('賣價記在買賣上');
  });
});
