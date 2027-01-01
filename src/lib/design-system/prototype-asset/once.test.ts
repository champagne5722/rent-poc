import { describe, expect, it } from 'vitest';
import { ASSET_STARTS, assetEntry, assetParams, assetView, startStore, type AssetViewPage } from './pages';
import { book, run, type Entry, type Store } from './store';
import type { Act, Ask, Ui } from './ui';
import type { Block, PageView, Row } from './view';

// 盲審的三條必改（#1835）：同一筆錢只算一次、撤回的路不會消失而且只還原那一件、現金帳能選期間。
// 全部從畫面上按得到的動作走，不直接改資料。

type Table = Extract<Block, { kind: 'table' }>;
const flat = (x: unknown) => JSON.stringify(x).replace(/\u00a0/g, ' ');

function owner(query: Record<string, string>, initial?: Store) {
  const params = assetParams(query);
  let store: Store = initial ?? startStore(params);
  const record = (actions: object[], notice: string) => {
    const r = run(store, actions, notice);
    if (r.blocked) return r.blocked;
    store = { ...r.store, last: { before: store.state, actions, n: 1 } };
    return '';
  };
  const ui = (): Ui => ({ store, s: store.state, set: () => undefined, act: record, save: record, move: () => undefined, open: () => undefined });
  const view = (page: AssetViewPage, more: Record<string, string> = {}): PageView => assetView(page, ui(), assetParams({ ...query, ...more }));
  const rows = (page: AssetViewPage, name: string, more?: Record<string, string>): readonly Row[] => {
    const v = view(page, more);
    return [...v.main, ...v.tabs.flatMap((t) => t.blocks)].find((b): b is Table => b.kind === 'table' && b.name === name)?.rows ?? [];
  };
  const actsOf = (row: Row | undefined): Act[] => [row?.acts?.main, ...(row?.acts?.rest ?? []), ...(row?.acts?.more ?? [])].filter((a): a is Act => !!a);
  /** 按一顆按鈕，對話框照填；回擋下的原因。 */
  const press = (act: Act | undefined, values: Record<string, string> = {}): string => {
    if (!act?.ask) throw new Error(`找不到這顆按鈕：${act?.label ?? '（沒有）'}`);
    const ask: Ask = act.ask();
    return ask.go({ ...ask.init, ...values }) || '';
  };
  /** 記一筆；有寫 fix 是修正那一筆。 */
  const note = (v: Record<string, string>, fix?: string) => {
    const { form } = assetEntry(ui(), { ...params, fix });
    return form.submit.run({ ...form.initialValues, ...v });
  };
  /** 頁首「其他」裡的「改回之前記的」：回能選的那幾件。 */
  const menu = (page: AssetViewPage) => view(page).menu.find((a) => a.label === '改回之前記的');
  const choices = (page: AssetViewPage) => menu(page)?.ask?.().fields?.[0].options ?? [];
  const takeBack = (page: AssetViewPage, text: string) => press(menu(page), { step: choices(page).find((o) => o.label.replace(/\u00a0/g, ' ').includes(text))!.value });
  const lead = (label: string) => {
    const v = view('sale');
    const found = [...v.main.flatMap((b) => (b.kind === 'lead' ? [b.lead.main, ...(b.lead.second ?? [])] : [])), ...v.actions].find((a) => a?.label === label);
    return found ?? undefined;
  };
  return { view, rows, actsOf, press, note, menu, choices, takeBack, lead, record, get state() { return store.state; } };
}
const PRICE = 46800000;
const sellIt = (at: ReturnType<typeof owner>, price = PRICE) => {
  expect(at.press(at.lead('記下簽了買賣合約'), { price: String(price) })).toBe('');
  expect(at.press(at.lead('記下過戶'), { price: String(price) })).toBe('');
};

describe('同一筆錢只算一次（#1587 的護欄）', () => {
  it('過戶前手記過賣價，過戶帶進同一個賣價：只算一次，看得出是同一筆，兩列都留著', async () => {
    const at = owner({ start: 'managed' });
    const left = book(at.state).left;
    await at.note({ dir: 'in', amount: String(PRICE), cat: '賣出', item: '賣價' });
    // 記下簽約時先帶入記過的金額
    expect(at.lead('記下簽了買賣合約')!.ask!().init?.price?.replace(/,/g, '')).toBe(String(PRICE));
    sellIt(at);
    expect(book(at.state).sale?.price).toBe(PRICE);
    expect(book(at.state).left).toBe(left);
    const all = at.rows('money', 'all').filter((r) => flat(r.cells).includes('賣價'));
    expect(all).toHaveLength(2);
    expect(all.filter((r) => flat(r.cells).includes('同一筆'))).toHaveLength(1);
    // 賣價不是花費
    expect(flat(at.rows('sale', 'costs'))).not.toContain('46,800,000');
  });
  it('屋主說不是同一筆，就兩筆都算；改回來又只算一次', async () => {
    const at = owner({ start: 'managed' });
    await at.note({ dir: 'in', amount: String(PRICE), cat: '賣出', item: '賣價' });
    sellIt(at);
    const mine = () => at.rows('money', 'all').find((r) => at.actsOf(r).some((a) => a.label === '不是同一筆'));
    expect(at.press(at.actsOf(mine()).find((a) => a.label === '不是同一筆'))).toBe('');
    expect(book(at.state).sale?.price).toBe(PRICE * 2);
    expect(at.takeBack('money', '不是同一筆')).toBe('');
    expect(book(at.state).sale?.price).toBe(PRICE);
  });
  it('金額不同時不默默吃掉：兩筆都在，說出兩個金額，能拿掉自己記的那一筆', async () => {
    for (const sold of [false, true]) {
      const at = owner({ start: 'managed' });
      await at.note({ dir: 'in', amount: '46000000', cat: '賣出', item: '賣價' });
      if (sold) sellIt(at);
      else expect(at.press(at.lead('記下簽了買賣合約'), { price: String(PRICE) })).toBe('');
      const heed = () => at.view('money').main.flatMap((b) => (b.kind === 'heeds' ? b.items : [])).find((h) => h.lead.includes('賣價'));
      expect(flat(heed()), `過戶 ${sold}`).toMatch(/46,000,000.*46,800,000/);
      expect(flat(at.rows('money', 'all'))).toContain('46,000,000');
      expect(at.press(heed()!.act)).toBe('');
      expect(heed(), `過戶 ${sold}`).toBeUndefined();
      expect(book(at.state).sale?.price ?? 0).toBe(sold ? PRICE : 0);
    }
  });
  it('代管交來的租金：自己又記一次，按下「收到了」前後都只算一次', async () => {
    const at = owner({ start: 'managed' });
    const left = book(at.state).left;
    // 22,000 的租金扣掉 2,000 的代管費，實際交來 20,000
    await at.note({ dir: 'in', amount: '20000', cat: '持有的收入', item: '安心代管交來的租金' });
    expect(book(at.state).left).toBe(left);
    expect(flat(at.view('money').changed)).toContain('同一筆');
    const row = at.rows('money', 'all').find((r) => flat(r.cells).includes('安心代管交來的租金'));
    expect(flat(row?.cells)).toMatch(/同一筆.*安心代管/);
    const todo = at.view('money').main.flatMap((b) => (b.kind === 'todo' ? b.lines : [])).find((l) => flat(l).includes('20,000'));
    expect(at.press(todo!.main!)).toBe('');
    expect(book(at.state).left).toBe(left);
  });
  it('代管租金、費用與交款六種順序，交款待辦在每個階段記下都只算一次', async () => {
    const entries = [
      { dir: 'in', amount: '22000', cat: '持有的收入', item: '1 月租金', unit: 'u3' },
      { dir: 'out', amount: '2000', cat: '付給業者', item: '1 月代管費', unit: 'u3' },
      { dir: 'in', amount: '20000', cat: '持有的收入', item: '代管交來的錢', unit: 'u3' },
    ];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      for (let deliveredAt = 0; deliveredAt <= 3; deliveredAt++) {
        const at = owner({ start: 'managed' });
        const before = book(at.state).left;
        const deliver = () => {
          const todo = at.view('money').main.flatMap((b) => (b.kind === 'todo' ? b.lines : [])).find((l) => flat(l).includes('20,000'));
          expect(at.press(todo!.main!)).toBe('');
        };
        for (let i = 0; i <= order.length; i++) {
          if (i === deliveredAt) deliver();
          if (i < order.length) await at.note(entries[order[i]]);
          expect(book(at.state).left, `順序 ${order}，交款在 ${deliveredAt}，第 ${i} 步`).toBe(before);
        }
        const row = at.rows('money', 'all').find((r) => r.name === '代管交來的錢');
        expect(flat(row?.cells)).toMatch(/同一筆.*代收.*代管費/);
        for (const item of entries.map((e) => e.item)) {
          const current = () => at.rows('money', 'all').find((r) => r.name === item);
          expect(at.press(at.actsOf(current()).find((a) => a.label === '拿掉這一筆'))).toBe('');
          expect(book(at.state).left, `拿掉 ${item}`).toBe(before);
          expect(at.press(at.actsOf(current()).find((a) => a.label === '改回來'))).toBe('');
          expect(book(at.state).left, `改回 ${item}`).toBe(before);
        }
      }
    }
  });
  it('代管交款以單位、月份和筆數區分不同的錢', async () => {
    const at = owner({ start: 'managed' });
    const before = book(at.state).left;
    const entry = { dir: 'in', amount: '20000', cat: '持有的收入', item: '代管交來的錢', unit: 'u3' };
    await at.note(entry);
    expect(book(at.state).left).toBe(before);
    await at.note({ ...entry, date: '2026-02-10', item: '其他月份交款' });
    expect(book(at.state).left).toBe(before + 20000);
    await at.note({ ...entry, unit: 'u2', item: '其他單位交款' });
    expect(book(at.state).left).toBe(before + 40000);
    await at.note({ ...entry, item: '同月另一筆交款' });
    expect(book(at.state).left).toBe(before + 60000);
  });
  it('委託涵蓋多個單位時，沒有代收紀錄的另一單位不套用交款比對', async () => {
    const initial = startStore(assetParams({ start: 'managed' }));
    const state = structuredClone(initial.state);
    state.cases.find((c: { id: string }) => c.id === 'M3').units.push('u2');
    const at = owner({ start: 'managed' }, { ...initial, state });
    const before = book(at.state).left;
    await at.note({ dir: 'in', amount: '20000', cat: '持有的收入', item: '2 樓另一筆款項', unit: 'u2' });
    expect(book(at.state).left).toBe(before + 20000);
  });
  it('業者一起交兩個月：每月交款及兩月合計都能辨認來源', async () => {
    const initial = startStore(assetParams({ start: 'managed' }));
    const state = structuredClone(initial.state);
    for (const e of state.entries.filter((x: Entry) => x.mandateId === 'M3' && (x.rentOf === '2026-12' || x.feeOf === '2026-12'))) {
      state.entries.push({ ...e, id: `another-${e.id}`, date: '2026-02-05', rentOf: e.rentOf ? '2026-02' : undefined, feeOf: e.feeOf ? '2026-02' : undefined, settledOn: undefined });
    }
    const at = owner({ start: 'managed' }, { ...initial, state });
    const before = book(at.state).left;
    await at.note({ dir: 'in', amount: '20000', cat: '持有的收入', item: '2 月交款', unit: 'u3', date: '2026-02-10' });
    expect(book(at.state).left).toBe(before);
    await at.note({ dir: 'in', amount: '20000', cat: '持有的收入', item: '1 月交款', unit: 'u3' });
    expect(book(at.state).left).toBe(before);
    await at.note({ dir: 'in', amount: '40000', cat: '持有的收入', item: '兩月交款', unit: 'u3' });
    expect(book(at.state).left).toBe(before);
  });
  it('先手記再收到業者月報，月報帶進代管費後重新對帳', async () => {
    const initial = startStore(assetParams({ start: 'managed' }));
    const state = structuredClone(initial.state);
    state.entries = state.entries.filter((e: Entry) => !(e.mandateId === 'M3' && e.feeOf === '2027-01'));
    const at = owner({ start: 'managed' }, { ...initial, state });
    await at.note({ dir: 'in', amount: '22000', cat: '持有的收入', item: '1 月租金', unit: 'u3' });
    await at.note({ dir: 'out', amount: '2000', cat: '付給業者', item: '1 月代管費', unit: 'u3' });
    await at.note({ dir: 'in', amount: '20000', cat: '持有的收入', item: '代管交來的錢', unit: 'u3' });
    expect(at.record([{ type: 'agentFee', id: 'M3', month: '2027-01', amount: 2000 }], '業者月報記下代管費')).toBe('');
    expect(book(at.state).left).toBe(351600);
    expect(flat(at.rows('money', 'all').find((r) => r.name === '代管交來的錢')?.cells)).toMatch(/同一筆.*代收.*代管費/);
  });
  it('租金、代管費自己又記一次，也只算一次；金額不同或別的月份的照算', async () => {
    const at = owner({ start: 'managed' });
    const left = book(at.state).left;
    await at.note({ dir: 'in', amount: '22000', cat: '持有的收入', item: '3 樓租金' });
    await at.note({ dir: 'out', amount: '2000', cat: '付給業者', item: '代管費' });
    expect(book(at.state).left).toBe(left);
    await at.note({ dir: 'in', amount: '5000', cat: '持有的收入', item: '保險理賠' });
    expect(book(at.state).left).toBe(left + 5000);
    await at.note({ dir: 'in', amount: '22000', cat: '持有的收入', item: '保險理賠', date: '2026-02-10' });
    expect(book(at.state).left).toBe(left + 27000);
    // 帶進來的只有一筆 22,000，第二筆自己記的同額是另一筆
    await at.note({ dir: 'in', amount: '22000', cat: '持有的收入', item: '違約金' });
    expect(book(at.state).left).toBe(left + 49000);
  });
  it('賣的花費只有一份：現金帳與賣掉這棟是同一筆', async () => {
    const at = owner({ start: 'waiting' });
    await at.note({ dir: 'out', amount: '2300', cat: '賣出', item: '代書費' });
    const id = (at.state.entries as Entry[]).find((e) => e.item === '代書費')!.id;
    expect(at.rows('money', 'all').filter((r) => r.id === id)).toHaveLength(1);
    expect(at.rows('sale', 'costs').map((r) => r.id)).toEqual([id]);
  });
  it('起點的資料裡沒有任何一筆被當成重複', () => {
    for (const start of ASSET_STARTS) expect(flat(owner({ start }).rows('money', 'all')), start).not.toContain('同一筆');
    expect(flat(owner({ state: 'long' }).rows('money', 'all'))).not.toContain('同一筆');
  });
});

describe('撤回的路不會消失，而且只還原那一件', () => {
  const docsIn = (at: ReturnType<typeof owner>) => at.state.docs.map((d: { name: string }) => d.name) as string[];
  const putDoc = (at: ReturnType<typeof owner>, name: string) => expect(at.press(at.view('docs').primary, { name, file: `${name}.pdf` })).toBe('');

  it('拿掉一筆之後放了別的文件：那一列還能改回來，文件留著', async () => {
    const at = owner({ start: 'managed' });
    await at.note({ dir: 'out', amount: '5300', cat: '持有的支出', item: '修馬達', file: '馬達單據.pdf' });
    const kept = book(at.state).left;
    const mine = () => at.rows('money', 'all').filter((r) => flat(r.name).includes('修馬達'));
    expect(at.press(at.actsOf(mine()[0]).find((a) => a.label === '拿掉這一筆'))).toBe('');
    expect(book(at.state).left).toBe(kept + 5300);
    putDoc(at, '火險保單');
    const back = mine().flatMap(at.actsOf).filter((a) => a.label === '改回來');
    expect(back).toHaveLength(1);
    expect(at.press(back[0])).toBe('');
    expect(book(at.state).left).toBe(kept);
    expect(mine()).toHaveLength(1);
    expect(docsIn(at)).toEqual(expect.arrayContaining(['火險保單', '馬達單據.pdf']));
  });
  it('修正過的也一樣：改回來是修正以前的金額', async () => {
    const at = owner({ start: 'managed' });
    await at.note({ dir: 'out', amount: '3500', cat: '持有的支出', item: '修馬達' });
    const before = book(at.state).left;
    const e = (at.state.entries as Entry[]).find((x) => x.item === '修馬達')!;
    expect(await at.note({ amount: '5300' }, e.id)).toMatchObject({ kind: 'done' });
    expect(book(at.state).left).toBe(before - 1800);
    await at.note({ dir: 'out', amount: '100', cat: '持有的支出', item: '郵資' });
    expect(at.takeBack('home', '修正好了')).toBe('');
    expect(book(at.state).left).toBe(before - 100);
  });
  it('收到代管交來的錢：委託那一列就能改回來，每一頁的「其他」也找得到', () => {
    const at = owner({ start: 'managed' });
    const before = at.state.cases;
    const todo = at.view('matters').main.flatMap((b) => (b.kind === 'todo' ? b.lines : [])).find((l) => flat(l).includes('20,000'));
    expect(at.press(todo!.main!)).toBe('');
    putDoc(at, '火險保單');
    for (const page of ['home', 'sale', 'money', 'docs', 'matters'] as const) expect(at.choices(page).map((o) => o.label).join(), page).toContain('火險保單');
    const row = at.rows('matters', 'running').find((r) => r.id === 'M3');
    expect(at.press(at.actsOf(row).find((a) => a.label === '改回來'))).toBe('');
    expect(at.state.cases).toEqual(before);
    expect(docsIn(at)).toContain('火險保單');
  });
  it('後面有別的事靠著它：擋下，說先處理哪一件，什麼都不動；處理完就能改', async () => {
    const at = owner({ start: 'managed' });
    await at.note({ dir: 'out', amount: '3500', cat: '持有的支出', item: '修馬達' });
    const row = () => at.rows('money', 'all').find((r) => r.name === '修馬達');
    expect(at.press(at.actsOf(row()).find((a) => a.label === '附單據'), { file: '馬達單據.pdf' })).toBe('');
    const now = at.state;
    expect(at.takeBack('money', '記好了')).toMatch(/馬達單據.*先/);
    expect(at.state).toBe(now);
    expect(at.takeBack('money', '馬達單據')).toBe('');
    expect(at.takeBack('money', '記好了')).toBe('');
    expect(row()).toBeUndefined();
  });
  it('過戶以後，過戶以前記的帳不能改回來，要先處理過戶', async () => {
    const at = owner({ start: 'waiting' });
    await at.note({ dir: 'out', amount: '3500', cat: '持有的支出', item: '修馬達' });
    expect(at.press(at.lead('記下過戶'))).toBe('');
    expect(at.takeBack('money', '修馬達')).toContain('過戶');
    expect(at.takeBack('money', '所有權移轉登記')).toBe('');
    expect(at.takeBack('money', '修馬達')).toBe('');
  });
  it('一開始沒有自己記過的事，就沒有這顆', () => {
    for (const start of ASSET_STARTS) for (const page of ['home', 'money', 'matters'] as const) expect(owner({ start }).menu(page), `${start} ${page}`).toBeUndefined();
  });
});

describe('現金帳選期間', () => {
  const pick = (v: PageView) => v.main.find((b) => b.kind === 'pick') as Extract<Block, { kind: 'pick' }>;
  it('預設持有至今，和資產主頁同一個數字', () => {
    const at = owner({ start: 'managed' });
    const v = at.view('money');
    expect(pick(v)).toMatchObject({ label: '期間', value: 'all' });
    expect(pick(v).options[0]).toMatchObject({ value: 'all', label: '持有至今' });
    expect(v.figure?.value).toBe(at.view('home').figure?.value);
  });
  it('代管中選 2027 年 1 月，剩 40,000 元；頁首、拆項、收入與支出一起變', () => {
    const at = owner({ start: 'managed' });
    const v = at.view('money', { period: '2027-01' });
    expect(pick(v).value).toBe('2027-01');
    expect(pick(v).options.find((o) => o.value === '2027-01')?.label).toBe('2027 年 1 月');
    expect(flat(v.figure)).toContain('40,000 元');
    expect(flat(v.figure?.label)).toContain('2027 年 1 月');
    const ledger = v.main.find((b): b is Table => b.kind === 'table' && b.name === 'ledger')!;
    expect(flat(ledger)).toMatch(/42,000.*2,000.*40,000/);
    expect(v.tabs.map((t) => [t.key, t.count])).toEqual([['all', 3], ['in', 2], ['out', 1], ['apart', 0]]);
    for (const r of at.rows('money', 'all', { period: '2027-01' })) expect(r.cells[0]).toMatch(/^2027-01/);
  });
  it('每個月加起來等於持有至今；選一年也對得上', () => {
    for (const start of ASSET_STARTS) {
      const at = owner({ start });
      const options = pick(at.view('money')).options.map((o) => o.value);
      const sum = (list: string[]) => list.reduce((n, p) => n + book(at.state, p).left, 0);
      expect(sum(options.filter((o) => o.length === 7)), start).toBe(book(at.state).left);
      expect(sum(options.filter((o) => o.length === 4)), start).toBe(book(at.state).left);
    }
  });
  it('那段期間沒有收支：不顯示 0，期間仍然能換；看不懂的期間當作持有至今', () => {
    const at = owner({ start: 'managed' });
    const v = at.view('money', { period: '2026-02' });
    expect(v.figure).toBeUndefined();
    expect(flat(v.main)).toContain('2026 年 2 月沒有');
    expect(pick(v).value).toBe('2026-02');
    expect(pick(at.view('money', { period: '2027-99' })).value).toBe('all');
  });
});

describe('盲審的建議', () => {
  it('有單據的那一列直接看得到「看單據」，修正後跟到修正後那一列', () => {
    const at = owner({ start: 'managed' });
    const row = at.rows('money', 'all').find((r) => r.name === '房屋稅')!;
    expect(row.acts?.rest?.some((a) => a && a.label === '看單據')).toBe(true);
    expect(row.acts?.tuck).toBe(true);
  });
  it('資產主頁的摘要直接連到每一筆', () => {
    expect(flat(owner({ start: 'managed' }).rows('home', 'ledger'))).toMatch(/asset-money\?tab=in.*asset-money\?tab=out/);
  });
  it('資料很長的時候，正在辦的事真的有案件', () => {
    const v = owner({ state: 'long' });
    expect(v.rows('matters', 'doing').length + v.rows('matters', 'running').length).toBeGreaterThanOrEqual(3);
  });
});
