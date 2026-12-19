import { describe, expect, it } from 'vitest';
import { buildListView, defaultViewState } from './view';
import { dateRangeOf, periodOverlaps } from './date-range';
import type { ListConfig, ListRule } from './types';

// 日期區間篩選（#954，規格 #994）。測試縫是純函式：給定列與區間，哪些列被留下。

interface Row { id: string; start: string | null; end: string | null }

const config: ListConfig<Row> = {
  key: 't', rowId: (r) => r.id, rowName: (r) => r.id, title: '測試',
  groupings: [{ id: 'g', label: 'g', keyOf: () => 'a', groups: [{ key: 'a', label: 'a' }] }],
  filters: [
    { id: 'term', label: '租期', kind: 'date-range', periodOf: (r) => ({ start: r.start, end: r.end }) },
    { id: 'kw', label: '關鍵字', kind: 'text', textOf: (r) => r.id },
  ],
  columns: [], orders: [{ id: 'o', label: 'o', compare: (a, b) => a.id.localeCompare(b.id) }],
  presets: [{ id: 'all', label: '全部', state: {} }],
  primary: (r) => r.id, open: { href: (r) => `/${r.id}` }, empty: { reason: '空' },
};
// 租期 2026-12-01 至 2026-12-31 的案件，與其他情形
const rows: Row[] = [
  { id: 'dec', start: '2026-12-01', end: '2026-12-31' },
  { id: 'open', start: '2026-12-15', end: null },
  { id: 'none', start: null, end: null },
  { id: 'jan', start: '2027-01-01', end: '2027-01-31' },
];
const rule = (value: unknown): ListRule => ({ path: ['term'], operator: 'overlaps', value });
const ids = (filters: ListRule[], source = rows) =>
  buildListView(config, source, { ...defaultViewState(config), filters }).sections.flatMap((s) => s.rows.map((r) => r.id)).sort();
const hit = (start: string | null, end: string | null, from: string, to: string) => ids([rule([from, to])], [{ id: 'x', start, end }]).length === 1;

describe('periodOverlaps', () => {
  it('區間完全在租期內、完全包住租期、跨過起日、跨過迄日，都列出', () => {
    expect(hit('2026-12-01', '2026-12-31', '2026-12-10', '2026-12-20')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-01', '2026-12-31')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-01', '2026-12-12')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-18', '2026-12-31')).toBe(true);
  });
  it('區間 12/1 到 12/31、租期 11/15 到 12/10：重疊就列出', () => {
    expect(hit('2026-11-15', '2026-12-10', '2026-12-01', '2026-12-31')).toBe(true);
  });
  it('完全在租期前或後，不列出', () => {
    expect(hit('2026-12-10', '2026-12-20', '2026-11-01', '2026-12-09')).toBe(false);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-21', '2026-12-31')).toBe(false);
  });
  it('邊界日兩端都列出，單日區間可用', () => {
    expect(hit('2026-12-10', '2026-12-20', '2026-12-01', '2026-12-10')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-20', '2026-12-31')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-15', '2026-12-15')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-10', '2026-12-10')).toBe(true);
    expect(hit('2026-12-10', '2026-12-20', '2026-12-21', '2026-12-21')).toBe(false);
  });
  it('沒有起日也沒有迄日：不列入', () => {
    expect(hit(null, null, '2000-01-01', '2999-12-31')).toBe(false);
    expect(periodOverlaps({ start: null, end: '2026-12-31' }, '2026-12-01', '2026-12-31')).toBe(false);
  });
  it('有起日沒迄日：起日當天與之後的區間列出，起日之前不列出', () => {
    expect(hit('2026-12-15', null, '2030-01-01', '2030-01-31')).toBe(true);
    expect(hit('2026-12-15', null, '2026-12-01', '2026-12-15')).toBe(true);
    expect(hit('2026-12-15', null, '2026-12-01', '2026-12-14')).toBe(false);
  });
});

describe('日期區間條件', () => {
  it('篩出租期與區間重疊的案件', () => {
    expect(ids([rule(['2026-12-20', '2026-12-31'])])).toEqual(['dec', 'open']);
    expect(ids([rule(['2027-01-31', '2027-02-28'])])).toEqual(['jan', 'open']);
  });
  it('只填一個日期、日期格式不對、迄日早於起日：條件不生效，不篩掉資料', () => {
    const all = ['dec', 'jan', 'none', 'open'];
    expect(ids([rule(['2026-12-01', undefined])])).toEqual(all);
    expect(ids([rule([undefined, '2026-12-31'])])).toEqual(all);
    expect(ids([rule(['2026-12-01', ''])])).toEqual(all);
    expect(ids([rule(['2026-12-31', '2026-12-01'])])).toEqual(all);
    expect(ids([rule(['12/01', '12/31'])])).toEqual(all);
    expect(ids([rule(undefined)])).toEqual(all);
  });
  it('與其他條件合用是「且」', () => {
    const kw: ListRule = { path: ['kw'], operator: 'contains', value: 'open' };
    expect(ids([rule(['2026-12-20', '2026-12-31']), kw])).toEqual(['open']);
  });
});

describe('dateRangeOf', () => {
  it('說明條件值的狀態', () => {
    expect(dateRangeOf(['2026-12-01', '2026-12-31'])).toEqual({ state: 'ready', from: '2026-12-01', to: '2026-12-31' });
    expect(dateRangeOf(['2026-12-01', '2026-12-01']).state).toBe('ready');
    expect(dateRangeOf(['2026-12-01', undefined])).toMatchObject({ state: 'incomplete', from: '2026-12-01', to: '' });
    expect(dateRangeOf(undefined)).toMatchObject({ state: 'incomplete', from: '', to: '' });
    expect(dateRangeOf(['2026-12-31', '2026-12-01'])).toMatchObject({ state: 'reversed', from: '2026-12-31', to: '2026-12-01' });
    expect(dateRangeOf(['2026-02-31', '2026-03-01']).state).toBe('incomplete');
  });
});
