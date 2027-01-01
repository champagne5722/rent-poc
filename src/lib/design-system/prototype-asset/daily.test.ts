import { describe, expect, it } from 'vitest';
import { pendingPrototype } from '../prototype-pending';
import { ASSET_SITUATIONS, ASSET_STARTS, assetEntry, assetLink, assetPageHref, assetParams, assetPrototype, assetShell, assetView, startStore, type AssetParams, type AssetViewPage } from './pages';
import { act as applyAct, book, entryLock, run, type Entry, type Store } from './store';
import type { Ui } from './ui';
import { undoLast } from './undo';
import type { Block, PageView } from './view';

// 現金帳、記一筆、文件、正在辦的事（#1834）：四頁和資產主頁用同一份資料，記的錢與附的文件每一頁都看得到。

const DAILY = ['money', 'docs', 'matters'] as const;
type Table = Extract<Block, { kind: 'table' }>;
const flat = (text: unknown) => String(text ?? '').replace(/ /g, ' ');

/** 會真的改資料的假畫面：save、act 走規則檔，結果留在 store。 */
function screen(query: Record<string, string>) {
  const params: AssetParams = assetParams(query);
  let store: Store = startStore(params);
  const record = (actions: object[], notice: string) => {
    const r = run(store, actions, notice);
    if (r.blocked) return r.blocked;
    store = { ...r.store, last: { before: store.state, actions, n: 1 } };
    return '';
  };
  const ui = (): Ui => ({ store, s: store.state, set: () => undefined, act: record, save: record, move: () => undefined, open: () => undefined });
  const view = (page: AssetViewPage): PageView => assetView(page, ui());
  const table = (page: AssetViewPage, tab: string, name: string) => view(page).tabs.find((t) => t.key === tab)?.blocks.find((b): b is Table => b.kind === 'table' && b.name === name);
  const fill = async (values: Record<string, string>, fix?: string) => {
    const { form } = assetEntry(ui(), { ...params, fix });
    return form.submit.run({ ...form.initialValues, ...values });
  };
  return { params, ui, view, table, fill, get state() { return store.state; }, get store() { return store; } };
}

describe('記一筆', () => {
  it('記支出：現金帳多一列，主頁與現金帳的合計一起變，單據在文件頁也找得到', async () => {
    const at = screen({ start: 'managed' });
    const before = book(at.state).left as number;
    const docs = at.state.docs.length;
    expect(await at.fill({ dir: 'out', amount: '12,000', cat: '持有的支出', item: '修水塔', file: '水塔單據.pdf' })).toEqual({ kind: 'done', href: assetPageHref('money', at.params) });
    expect(book(at.state).left).toBe(before - 12000);
    expect(at.table('money', 'all', 'all')?.rows.map((r) => r.name)).toContain('修水塔');
    expect(at.view('money').figure?.value).toBe(at.view('home').figure?.value);
    expect(at.state.docs).toHaveLength(docs + 1);
    expect(flat(JSON.stringify(at.table('docs', 'entry', 'entry')?.rows))).toContain('修水塔');
    expect(at.view('money').changed.join()).toContain('收入扣掉支出');
  });
  it('記收入：合計變多；押金這類不算進去的，合計不動並說明原因', async () => {
    const at = screen({ start: 'managed' });
    const before = book(at.state).left as number;
    await at.fill({ dir: 'in', amount: '5000', cat: '持有的收入', item: '保險理賠' });
    expect(book(at.state).left).toBe(before + 5000);
    await at.fill({ dir: 'out', amount: '900000', cat: '買進', item: '' });
    expect(book(at.state).left).toBe(before + 5000);
    expect(at.view('money').changed.join()).toContain('不算進收入扣掉支出');
  });
  it('修正：先帶入原本的內容，存好後只算修正後的金額，兩筆都留著；帶進來的不能在這裡改', async () => {
    const at = screen({ start: 'managed' });
    await at.fill({ dir: 'out', amount: '12000', cat: '持有的支出', item: '修水塔' });
    const e = at.state.entries.find((x: Entry) => x.item === '修水塔') as Entry;
    const after = book(at.state).left as number;
    expect(assetEntry(at.ui(), { ...at.params, fix: e.id }).form.initialValues).toMatchObject({ dir: 'out', amount: '12000', cat: '持有的支出', item: '修水塔' });
    await at.fill({ amount: '2000' }, e.id);
    expect(book(at.state).left).toBe(after + 10000);
    expect(at.state.entries.some((x: Entry) => x.id === e.id)).toBe(true);
    const rent = at.state.entries.find((x: Entry) => x.period) as Entry;
    expect(entryLock(at.state, rent)).toContain('帶進來的');
    for (const fix of [rent.id, 'no-such']) expect(assetEntry(at.ui(), { ...at.params, fix }).form.unavailable, fix).toBeTruthy();
  });
  it('撤銷之後整份狀態和記之前一樣', async () => {
    const at = screen({ start: 'managed' });
    const before = at.state;
    await at.fill({ dir: 'out', amount: '12000', cat: '持有的支出', item: '修水塔', file: '水塔單據.pdf' });
    expect(at.state).not.toEqual(before);
    expect(undoLast(before, at.store.last!.actions)).toEqual(before);
  });
  it('欄位的檢查：金額要是正整數，日期不能晚於今天', () => {
    const at = screen({ start: 'managed' });
    const fields = assetEntry(at.ui(), at.params).form.groups.flatMap((g) => g.rows.flat());
    const check = (name: string, value: string) => fields.find((f) => f.name === name)?.check?.(value, {});
    for (const bad of ['0', '-5', '1.5', 'abc']) expect(check('amount', bad), bad).toBeTruthy();
    expect(check('amount', '1,200')).toBeUndefined();
    expect(check('date', '2099-01-01')).toContain('還沒到');
    expect(check('date', '2026-02-30')).toBeTruthy();
    expect(check('date', at.state.today)).toBeUndefined();
  });
});

describe('四頁的規則', () => {
  it('每個起點與狀況都算得出內容；頁籤 0 個或 2 到 6 個，名稱 2 到 6 個字；至多一顆主要按鈕', () => {
    for (const start of ASSET_STARTS)
      for (const state of ASSET_SITUATIONS)
        for (const page of DAILY) {
          const view = screen({ start, state }).view(page);
          const at = `${start} ${state} ${page}`;
          expect([0, 2, 3, 4, 5, 6], at).toContain(view.tabs.length);
          for (const t of view.tabs) expect(t.label, at).toMatch(/^.{2,6}$/);
          if (view.primary) for (const b of view.main) if (b.kind === 'todo') expect(b.hero, at).toBe(false);
        }
  });
  it('正在辦的事列出每一件合約、委託與買賣，一件只出現一次', () => {
    for (const start of ASSET_STARTS) {
      const at = screen({ start });
      const view = at.view('matters');
      const ids = [...view.main, ...view.tabs.flatMap((t) => t.blocks)].filter((b): b is Table => b.kind === 'table').flatMap((b) => b.rows.map((r) => r.id));
      expect([...ids].sort(), start).toEqual(at.state.cases.map((c: { id: string }) => c.id).sort());
    }
  });
  it('過戶之後，還沒做到約定那一天的委託仍列在現在有效', () => {
    const at = screen({ start: 'sold' });
    const running = at.view('matters').main.find((b): b is Table => b.kind === 'table' && b.name === 'running');
    expect(running?.rows.map((r) => r.id)).toContain('M3');
  });
  it('過戶之後，押金寫要交給買方，並連到賣掉這棟', () => {
    const heeds = (start: string) => (screen({ start }).view('money').main.find((b) => b.kind === 'heeds') as Extract<Block, { kind: 'heeds' }>).items.find((h) => h.id === 'deposit');
    expect(heeds('sold')?.text).toContain('要交給買方');
    expect(heeds('sold')?.act?.href).toContain('asset-sale');
    expect(heeds('managed')?.text).not.toContain('買方');
  });
  it('很多件時先顯示 10 件，其餘按了才看；數量寫全部的', () => {
    const at = screen({ start: 'managed' });
    const lease = at.state.cases.find((c: { type: string }) => c.type === 'lease');
    const many = { ...at.state, cases: [...at.state.cases, ...Array.from({ length: 12 }, (_, i) => ({ ...lease, id: `many-${i}` }))] };
    const running = assetView('matters', { ...at.ui(), s: many }).main.find((b): b is Table => b.kind === 'table' && b.name === 'running');
    expect([running?.rows.length, running?.first, running?.note]).toEqual([15, 10, '15 件']);
  });
  it('業者那裡還有錢時，等你記的寫了，要知道就不再寫一次', () => {
    const { main } = screen({ start: 'managed' }).view('money');
    expect(JSON.stringify(main).match(/還在安心代管那裡|沒交給你/g)).toHaveLength(1);
  });
  it('沒有人用的單位只在單位表，待辦不重複列', () => {
    const at = screen({ start: 'managed', state: 'long' });
    const todo = at.view('home').main.find((b) => b.kind === 'todo') as Extract<Block, { kind: 'todo' }>;
    expect(todo.lines.filter((l) => l.title.includes('沒有人用'))).toEqual([]);
    const units = at.view('home').main.find((b): b is Table => b.kind === 'table' && JSON.stringify(b.rows).includes('沒有人用'));
    expect(units?.rows.length).toBe(at.state.units.length);
  });
  it('四頁之間、和資產主頁之間帶著同一個起點；表單才有的狀況不帶過去', () => {
    const p = assetParams({ start: 'renting', later: '1', state: 'failed' });
    for (const page of [...DAILY, 'home', 'sale'] as const) expect(assetPageHref(page, p)).not.toContain('failed');
    expect(assetLink(`${assetPageHref('entry', p).split('?')[0]}?fix=e1`, p)).toMatch(/start=renting.*fix=e1$/);
  });
  it('側欄是屋主自己，資產這組的暫用頁也是，別組原型不變', () => {
    const name = assetShell().org;
    expect(name).toBe('陳先生');
    for (const page of [...DAILY, 'entry', 'home', 'sale'] as const) expect(assetPrototype(page, assetParams({}), '2027-01-10', '四層透天', () => undefined).shell?.org).toBe(name);
    expect(pendingPrototype(['properties', 'house-managed-0-normal', 'title']).shell?.org).toBe(name);
    expect(pendingPrototype(['properties', 'asset-6']).shell?.org).not.toBe(name);
  });
});

it('規則檔：拿掉一筆會留下兩筆，合計回到沒記的時候', () => {
  const s = startStore(assetParams({ start: 'managed' })).state;
  const added = applyAct(s, { type: 'addEntry', date: s.today, item: '修水塔', amount: 12000, cat: '持有的支出', dir: 'out', units: [s.units[0].id] }).state;
  const e = added.entries.at(-1) as Entry;
  const gone = applyAct(added, { type: 'voidEntry', id: e.id }).state;
  expect(gone.entries).toHaveLength(s.entries.length + 2);
  expect(book(gone).left).toBe(book(s).left);
});
