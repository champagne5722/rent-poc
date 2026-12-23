import { describe, expect, it } from 'vitest';
import { compareValues, formatAmount, initialListState, listReducer, pageSelection, queryOf, runQuery, type ListAction, type ListState, type ListTableData } from './list-table';

// 資料表的搜尋、篩選、排序、分頁與選取（#1222）。畫面由 ListTemplate.render.test.ts 驗。

const STATUS = { a: { label: '簽署中', tone: 'progress' }, b: { label: '已完成', tone: 'success' }, c: { label: '草稿', tone: 'neutral' } } as const;
const row = (id: string, title: string, type: string, status: keyof typeof STATUS, wait: number | undefined, rent: number, on: string) => ({ id, href: `/x/${id}`, values: { title, type, party: `屋主 ${id}`, status: STATUS[status], wait, rent, on } });
const table: ListTableData = {
  id: 'contracts',
  label: '合約',
  columns: [
    { key: 'title', label: '物件', kind: 'title' },
    { key: 'type', label: '合約類型', kind: 'text' },
    { key: 'party', label: '對象', kind: 'text' },
    { key: 'status', label: '狀態', kind: 'status', order: ['草稿', '簽署中', '已完成'] },
    { key: 'wait', label: '等待', kind: 'days', warnFrom: 5 },
    { key: 'rent', label: '月租金', kind: 'amount' },
    { key: 'on', label: '更新日期', kind: 'date' },
  ],
  rows: [
    row('1', '信義路三段 120 號 5 樓', '租賃合約', 'a', 2, 25000, '2026-12-18'),
    row('2', '民生東路二段 88 號', '包租合約', 'a', 12, 9000, '2026-12-17'),
    row('3', '中山北路一段 33 號', '租賃合約', 'b', undefined, 100000, '2026-12-16'),
    row('4', '復興南路 ＡＢ 棟', '轉租合約', 'c', undefined, 30000, '2026-12-15'),
    row('5', '信義路五段 7 號', '包租合約', 'b', undefined, 30000, '2026-12-14'),
  ],
  facets: [
    { key: 'status', label: '狀態', options: ['草稿', '簽署中', '已完成'] },
    { key: 'type', label: '合約類型', options: ['租賃合約', '包租合約', '轉租合約', '委託管理合約'] },
  ],
  search: { label: '搜尋物件或對象', placeholder: '物件或對象', keys: ['title', 'party'] },
  emptyText: '沒有。',
  noMatchText: '找不到。',
  sort: { key: 'on', direction: 'desc' },
};
const other: ListTableData = { ...table, id: 'other', label: '其他', rows: table.rows.slice(0, 2) };
const tables = [table, other];
const run = (...actions: ListAction[]): ListState => actions.reduce((s, a) => listReducer(tables, s, a), initialListState(tables));
const ids = (state: ListState) => runQuery(tables.find((t) => t.id === state.tableId)!, state.queries[state.tableId]).rows.map((r) => r.id);
const query = (patch: Extract<ListAction, { type: 'query' }>['patch']): ListAction => ({ type: 'query', patch });

describe('搜尋', () => {
  it('找物件與對象，每個詞都要符合，不分全形半形、大小寫與空白', () => {
    expect(ids(run(query({ search: '信義路' })))).toEqual(['1', '5']);
    expect(ids(run(query({ search: '  信義  屋主5 ' })))).toEqual(['5']);
    expect(ids(run(query({ search: '120號5樓' })))).toEqual(['1']);
    expect(ids(run(query({ search: 'ab棟' })))).toEqual(['4']);
  });
  it('不找沒有列在搜尋範圍的欄位；只有空白等於沒有搜尋', () => {
    expect(ids(run(query({ search: '包租合約' })))).toEqual([]);
    expect(ids(run(query({ search: '   ' })))).toHaveLength(5);
  });
});

describe('篩選', () => {
  it('同一個篩選的選項是「或」，不同篩選之間是「且」', () => {
    expect(ids(run(query({ facets: { status: ['簽署中', '草稿'] } })))).toEqual(['1', '2', '4']);
    expect(ids(run(query({ facets: { status: ['簽署中', '草稿'], type: ['包租合約'] } })))).toEqual(['2']);
  });
  it('每個選項的筆數：套用搜尋與其他篩選，不套用自己這個篩選；沒有的是 0', () => {
    const result = runQuery(table, run(query({ facets: { status: ['簽署中'] } })).queries.contracts);
    expect(result.counts.status).toEqual({ 草稿: 1, 簽署中: 2, 已完成: 2 });
    expect(result.counts.type).toEqual({ 租賃合約: 1, 包租合約: 1, 轉租合約: 0, 委託管理合約: 0 });
  });
  it('清除篩選：搜尋與篩選清空，排序與每頁筆數不變', () => {
    const state = run(query({ search: '信義', facets: { status: ['簽署中'] } }), query({ pageSize: 20 }), { type: 'sort', key: 'rent' }, { type: 'clear' });
    expect(state.queries.contracts).toEqual({ search: '', facets: {}, sort: { key: 'rent', direction: 'asc' }, page: 1, pageSize: 20 });
  });
});

describe('排序', () => {
  const sorted = (key: string, times = 1) => ids(run(...Array.from({ length: times }, (): ListAction => ({ type: 'sort', key }))));
  it('按一下升冪，再按一下降冪，再按回升冪', () => {
    expect(sorted('rent')).toEqual(['2', '1', '4', '5', '3']);
    expect(sorted('rent', 2)).toEqual(['3', '4', '5', '1', '2']);
    expect(sorted('rent', 3)).toEqual(sorted('rent'));
  });
  it('數字照大小排，不照字排；沒有值的列兩個方向都在最後', () => {
    expect(sorted('wait')).toEqual(['1', '2', '3', '4', '5']);
    expect(sorted('wait', 2)).toEqual(['2', '1', '3', '4', '5']);
  });
  it('狀態照指定的順序排，不照筆畫', () => {
    expect(sorted('status')).toEqual(['4', '1', '2', '3', '5']);
  });
  it('一開始就照資料指定的排序', () => {
    expect(ids(initialListState(tables))).toEqual(['1', '2', '3', '4', '5']);
    expect(initialListState(tables).queries.contracts.sort).toEqual({ key: 'on', direction: 'desc' });
  });
});

describe('分頁', () => {
  const big: ListTableData = { ...table, rows: Array.from({ length: 23 }, (_, i) => row(String(i + 1).padStart(2, '0'), `物件 ${i + 1}`, '租賃合約', 'a', 1, 1, '2026-01-01')) };
  const result = (page: number, pageSize = 10) => runQuery(big, { ...initialListState([big]).queries.contracts, page, pageSize });
  it('寫出第幾到第幾筆、共幾頁', () => {
    expect([result(1).from, result(1).to, result(1).pageCount]).toEqual([1, 10, 3]);
    expect([result(3).from, result(3).to, result(3).pageRows.length]).toEqual([21, 23, 3]);
    expect([result(1, 50).to, result(1, 50).pageCount]).toEqual([23, 1]);
  });
  it('超出範圍的頁數停在第一頁或最後一頁；沒有資料時是 0 筆、1 頁', () => {
    expect([result(0).page, result(99).page]).toEqual([1, 3]);
    const none = runQuery({ ...big, rows: [] }, initialListState([big]).queries.contracts);
    expect([none.total, none.from, none.to, none.pageCount]).toEqual([0, 0, 0, 1]);
  });
  it('rows 是符合條件的全部列，不只這一頁（上一筆、下一筆用它）', () => {
    expect(result(2).rows).toHaveLength(23);
  });
  it('搜尋、篩選、排序、每頁筆數改變時回到第 1 頁；只換頁時不動其他條件', () => {
    const at2 = query({ page: 2 });
    for (const action of [query({ search: '信' }), query({ facets: { status: ['草稿'] } }), query({ pageSize: 20 }), { type: 'sort', key: 'rent' } as const, { type: 'clear' } as const]) expect(run(at2, action).queries.contracts.page).toBe(1);
    expect(run(query({ search: '信' }), at2).queries.contracts).toMatchObject({ search: '信', page: 2 });
  });
});

describe('選取', () => {
  const pick = (...rowIds: string[]): ListAction[] => rowIds.map((id) => ({ type: 'select-row', id }));
  const small = query({ pageSize: 2 });
  it('按一下選取，再按一下取消', () => {
    expect(run(...pick('1', '3')).selected).toEqual(['1', '3']);
    expect(run(...pick('1', '3', '1')).selected).toEqual(['3']);
  });
  it('整頁全選只選這一頁，取消也只取消這一頁；換頁與排序保留選取', () => {
    const first = run(small, { type: 'select-page', checked: true });
    expect(first.selected).toEqual(['1', '2']);
    const second = [small, { type: 'select-page', checked: true }, query({ page: 2 })] as ListAction[];
    expect(run(...second).selected).toEqual(['1', '2']);
    expect(run(...second, { type: 'select-page', checked: true }).selected).toEqual(['1', '2', '3', '4']);
    expect(run(...second, { type: 'select-page', checked: true }, { type: 'select-page', checked: false }).selected).toEqual(['1', '2']);
    expect(run(...pick('1'), { type: 'sort', key: 'rent' }, query({ pageSize: 20 })).selected).toEqual(['1']);
  });
  it('搜尋或篩選後，看不到的列從選取拿掉；清除條件後不會自己回來', () => {
    expect(run(...pick('1', '3'), query({ search: '信義' })).selected).toEqual(['1']);
    expect(run(...pick('1', '3'), query({ facets: { status: ['已完成'] } })).selected).toEqual(['3']);
    expect(run(...pick('1', '3'), query({ search: '信義' }), { type: 'clear' }).selected).toEqual(['1']);
  });
  it('切換情境後選取清空，兩個情境的條件各自保留', () => {
    const state = run(...pick('1'), query({ search: '信義' }), { type: 'table', id: 'other' });
    expect(state.selected).toEqual([]);
    expect([state.queries.contracts.search, state.queries.other.search]).toEqual(['信義', '']);
    expect(run({ type: 'table', id: 'nope' }).tableId).toBe('contracts');
  });
  it('取消選取', () => {
    expect(run(...pick('1', '3'), { type: 'select-none' }).selected).toEqual([]);
  });
  it('整頁勾選框的三種樣子：沒有、部分、全部', () => {
    const page = table.rows.slice(0, 2);
    expect(pageSelection([], page)).toBe(false);
    expect(pageSelection(['3'], page)).toBe(false);
    expect(pageSelection(['1', '3'], page)).toBe('indeterminate');
    expect(pageSelection(['1', '2', '3'], page)).toBe(true);
    expect(pageSelection(['1'], [])).toBe(false);
  });
});

describe('資料換了之後', () => {
  it('新的資料表沒有條件時用預設條件，不會出錯', () => {
    const state = initialListState([table]);
    expect(queryOf(state, other)).toEqual(initialListState([other]).queries.other);
    expect(listReducer([other], { ...state, tableId: 'other' }, { type: 'query', patch: { search: '信義' } }).queries.other.search).toBe('信義');
  });
});

describe('金額', () => {
  it('千分位加「元」', () => {
    expect([0, 950, 25000, 1250000].map(formatAmount)).toEqual(['0 元', '950 元', '25,000 元', '1,250,000 元']);
  });
});

describe('第二順序（thenBy，#1222）', () => {
  const second: ListTableData = { ...table, id: 'second', sort: { key: 'status', direction: 'asc' }, thenBy: { key: 'on', direction: 'asc' } };
  const order = (sort: { key: string; direction: 'asc' | 'desc' }) => runQuery(second, { ...queryOf(initialListState([second]), second), sort, pageSize: 50 }).rows.map((r) => r.id);

  it('主要排序的值相同時，照第二順序；主要排序反過來，第二順序不跟著反', () => {
    // 簽署中：1（12-18）、2（12-17）；已完成：3（12-16）、5（12-14）
    expect(order({ key: 'status', direction: 'asc' })).toEqual(['4', '2', '1', '5', '3']);
    expect(order({ key: 'status', direction: 'desc' })).toEqual(['5', '3', '2', '1', '4']);
  });
  it('主要排序就是第二順序的欄位時，只照主要排序', () => {
    expect(order({ key: 'on', direction: 'desc' })).toEqual(['1', '2', '3', '4', '5']);
  });
  it('沒有寫第二順序的表，值相同的列維持資料原本的順序', () => {
    const plain = runQuery(table, { ...queryOf(initialListState([table]), table), sort: { key: 'status', direction: 'asc' }, pageSize: 50 });
    expect(plain.rows.map((r) => r.id)).toEqual(['4', '1', '2', '3', '5']);
  });
});

describe('指定順序的欄位（order，#1364、#1353）', () => {
  const column = { key: 'status', label: '狀態', kind: 'status', order: ['草稿', ['簽署中', '等前提生效'], '已完成'] } as const;
  const cell = (label: string) => ({ label, tone: 'neutral' }) as const;

  it('不在順序裡的值排在所有已知的值後面', () => {
    expect(compareValues(column, cell('沒列出的狀態'), cell('已完成'))).toBeGreaterThan(0);
    expect(compareValues(column, cell('草稿'), cell('沒列出的狀態'))).toBeLessThan(0);
    expect(compareValues(column, cell('沒列出的狀態'), cell('另一個沒列出的'))).toBe(0);
  });

  it('同一組的值排在同一個位置', () => {
    expect(compareValues(column, cell('簽署中'), cell('等前提生效'))).toBe(0);
    expect(compareValues(column, cell('等前提生效'), cell('草稿'))).toBeGreaterThan(0);
    expect(compareValues(column, cell('等前提生效'), cell('已完成'))).toBeLessThan(0);
  });
});
