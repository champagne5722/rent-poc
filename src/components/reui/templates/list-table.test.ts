import { describe, expect, it } from 'vitest';
import { compareValues, formatAmount, type ListSort, type ListTableData } from './list-table';
import { rowsOf } from './list-table-test-rows';

// 資料表的搜尋與排序（#1222）。畫面、篩選、分頁與勾選由 blocks.render.test.ts 與渲染後量測驗。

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
const ids = (condition?: Parameters<typeof rowsOf>[1], from = table) => rowsOf(from, condition).map((r) => r.id);

describe('搜尋', () => {
  it('找物件與對象，每個詞都要符合，不分全形半形、大小寫與空白', () => {
    expect(ids({ search: '信義路' })).toEqual(['1', '5']);
    expect(ids({ search: '  信義  屋主5 ' })).toEqual(['5']);
    expect(ids({ search: '120號5樓' })).toEqual(['1']);
    expect(ids({ search: 'ab棟' })).toEqual(['4']);
  });
  it('不找沒有列在搜尋範圍的欄位；只有空白等於沒有搜尋', () => {
    expect(ids({ search: '包租合約' })).toEqual([]);
    expect(ids({ search: '   ' })).toHaveLength(5);
  });
});

describe('排序', () => {
  const sorted = (key: string, direction: ListSort['direction'] = 'asc') => ids({ sort: { key, direction } });
  it('數字照大小排，不照字排；沒有值的列兩個方向都在最後', () => {
    expect(sorted('rent')).toEqual(['2', '1', '4', '5', '3']);
    expect(sorted('rent', 'desc')).toEqual(['3', '4', '5', '1', '2']);
    expect(sorted('wait')).toEqual(['1', '2', '3', '4', '5']);
    expect(sorted('wait', 'desc')).toEqual(['2', '1', '3', '4', '5']);
  });
  it('狀態照指定的順序排，不照筆畫', () => {
    expect(sorted('status')).toEqual(['4', '1', '2', '3', '5']);
  });
  it('一開始就照資料指定的排序', () => {
    expect(ids()).toEqual(['1', '2', '3', '4', '5']);
  });
});

describe('金額', () => {
  it('千分位加「元」', () => {
    expect([0, 950, 25000, 1250000].map(formatAmount)).toEqual(['0 元', '950 元', '25,000 元', '1,250,000 元']);
  });
});

describe('第二順序（thenBy，#1222）', () => {
  const second: ListTableData = { ...table, id: 'second', sort: { key: 'status', direction: 'asc' }, thenBy: { key: 'on', direction: 'asc' } };
  const order = (sort: ListSort) => ids({ sort }, second);

  it('主要排序的值相同時，照第二順序；主要排序反過來，第二順序不跟著反', () => {
    // 簽署中：1（12-18）、2（12-17）；已完成：3（12-16）、5（12-14）
    expect(order({ key: 'status', direction: 'asc' })).toEqual(['4', '2', '1', '5', '3']);
    expect(order({ key: 'status', direction: 'desc' })).toEqual(['5', '3', '2', '1', '4']);
  });
  it('主要排序就是第二順序的欄位時，只照主要排序', () => {
    expect(order({ key: 'on', direction: 'desc' })).toEqual(['1', '2', '3', '4', '5']);
  });
  it('沒有寫第二順序的表，值相同的列維持資料原本的順序', () => {
    expect(ids({ sort: { key: 'status', direction: 'asc' } })).toEqual(['4', '1', '2', '3', '5']);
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
