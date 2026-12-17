import { describe, expect, it } from 'vitest';
import {
  buildListView,
  OTHER_GROUP_KEY,
  defaultViewState,
  parseViewState,
  presetState,
  presetCounts,
} from './view';
import { NO_GROUPING, type ListConfig } from './types';

interface Row {
  id: string;
  name: string;
  status: 'draft' | 'active' | 'done' | 'weird';
  tags: string[];
  rent: number;
  archived?: boolean;
}

const rows: Row[] = [
  { id: 'a', name: '信義路 A', status: 'active', tags: ['住宅'], rent: 30000 },
  { id: 'b', name: '忠孝路 B', status: 'draft', tags: ['店面', '住宅'], rent: 20000 },
  { id: 'c', name: '仁愛路 C', status: 'done', tags: ['辦公'], rent: 50000 },
  { id: 'd', name: '和平路 D', status: 'active', tags: ['辦公'], rent: 10000, archived: true },
  { id: 'e', name: '新生路 E', status: 'weird', tags: [], rent: 40000 },
];

const config: ListConfig<Row> = {
  key: 'test',
  rowId: (r) => r.id,
  title: '測試',
  groupings: [
    {
      id: 'status',
      label: '狀態',
      keyOf: (r) => r.status,
      groups: [
        { key: 'draft', label: '草稿' },
        { key: 'active', label: '進行中' },
        { key: 'done', label: '已結束' },
      ],
      collapsedByDefault: ['done'],
    },
  ],
  filters: [
    { id: 'status', label: '狀態', kind: 'select', options: [], valuesOf: (r) => [r.status] },
    { id: 'tag', label: '型態', kind: 'select', options: [], valuesOf: (r) => r.tags },
    { id: 'keyword', label: '關鍵字', kind: 'text', textOf: (r) => `${r.name} ${r.id}` },
  ],
  columns: [
    { id: 'rent', label: '租金', defaultOn: true, render: (r) => r.rent },
    { id: 'tags', label: '型態', defaultOn: false, render: (r) => r.tags.join() },
  ],
  orders: [
    { id: 'name', label: '名稱', compare: (a, b) => a.name.localeCompare(b.name, 'zh-Hant') },
    { id: 'rent', label: '租金', compare: (a, b) => a.rent - b.rent },
  ],
  presets: [
    { id: 'all', label: '全部', state: {} },
    { id: 'open', label: '進行中', state: { filters: [{ path: ['status'], operator: 'is_any_of', value: ['draft', 'active'] }], orderBy: 'rent', direction: 'desc' } },
  ],
  isArchived: (r) => Boolean(r.archived),
  primary: (r) => r.name,
  rowName: (r) => r.name,
  open: { href: (r) => `/x/${r.id}` },
  empty: { reason: '還沒有資料' },
};

const ids = (sections: { rows: Row[] }[]) => sections.map((s) => s.rows.map((r) => r.id));

describe('defaultViewState', () => {
  it('取第一個分組、第一個排序、預設開啟的欄位，並隱藏封存', () => {
    expect(defaultViewState(config)).toEqual({
      groupBy: 'status',
      orderBy: 'name',
      direction: 'asc',
      filters: [],
      columns: ['rent'],
      showEmptyGroups: false,
      showArchived: false,
    });
  });
  it('沒有分組設定時用不分組', () => {
    expect(defaultViewState({ ...config, groupings: [] }).groupBy).toBe(NO_GROUPING);
  });
});

describe('presetState', () => {
  it('預設檢視只覆蓋它列出的項目', () => {
    const s = presetState(config, 'open');
    expect(s.orderBy).toBe('rent');
    expect(s.direction).toBe('desc');
    expect(s.groupBy).toBe('status');
    expect(s.columns).toEqual(['rent']);
  });
  it('不認得的檢視 id 退回第一個預設檢視', () => {
    expect(presetState(config, 'nope')).toEqual(presetState(config, 'all'));
  });
});

describe('buildListView', () => {
  it('依分組的固定順序切段，空分組預設不顯示', () => {
    const r = buildListView(config, rows, defaultViewState(config));
    expect(r.sections.map((s) => s.key)).toEqual(['draft', 'active', 'done', OTHER_GROUP_KEY]);
    expect(ids(r.sections)).toEqual([['b'], ['a'], ['c'], ['e']]);
  });
  it('分組裡沒有的值收進最後的「其他」段，不讓列消失', () => {
    const r = buildListView(config, rows, defaultViewState(config));
    const last = r.sections.at(-1)!;
    expect(last.key).toBe(OTHER_GROUP_KEY);
    expect(last.label).toBe('其他');
  });
  it('顯示空的分組時保留沒有列的段', () => {
    const only = rows.filter((x) => x.status === 'active');
    const r = buildListView(config, only, { ...defaultViewState(config), showEmptyGroups: true });
    expect(r.sections.map((s) => s.key)).toEqual(['draft', 'active', 'done']);
  });
  it('collapsedByDefault 標在對應的段', () => {
    const r = buildListView(config, rows, defaultViewState(config));
    expect(r.sections.find((s) => s.key === 'done')!.collapsedByDefault).toBe(true);
    expect(r.sections.find((s) => s.key === 'active')!.collapsedByDefault).toBe(false);
  });
  it('封存的列預設隱藏，顯示封存後出現，且 total 跟著變', () => {
    const base = defaultViewState(config);
    expect(buildListView(config, rows, base).total).toBe(4);
    const r = buildListView(config, rows, { ...base, showArchived: true, groupBy: NO_GROUPING });
    expect(r.total).toBe(5);
    expect(ids(r.sections)[0]).toContain('d');
  });
  it('不分組時只有一段，且依排序與方向', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING, orderBy: 'rent' };
    expect(ids(buildListView(config, rows, base).sections)).toEqual([['b', 'a', 'e', 'c']]);
    expect(ids(buildListView(config, rows, { ...base, direction: 'desc' }).sections)).toEqual([['c', 'e', 'a', 'b']]);
  });
  it('不分組且沒有列時沒有任何段', () => {
    const r = buildListView(config, [], { ...defaultViewState(config), groupBy: NO_GROUPING });
    expect(r.sections).toEqual([]);
  });
  it('select 篩選：是／不是，且一列有多個值時任一命中即算', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING };
    const is = buildListView(config, rows, { ...base, filters: [{ path: ['tag'], operator: 'is_any_of', value: ['店面'] }] });
    expect(ids(is.sections)).toEqual([['b']]);
    const not = buildListView(config, rows, { ...base, filters: [{ path: ['tag'], operator: 'is_none_of', value: ['住宅'] }] });
    expect(ids(not.sections)).toEqual([['c', 'e']]);
  });
  it('negated 會反轉條件', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING };
    const r = buildListView(config, rows, { ...base, filters: [{ path: ['tag'], operator: 'is_any_of', value: ['住宅'], negated: true }] });
    expect(ids(r.sections)).toEqual([['c', 'e']]);
  });
  it('text 篩選：包含與不包含，忽略大小寫與前後空白', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING };
    const has = buildListView(config, rows, { ...base, filters: [{ path: ['keyword'], operator: 'contains', value: ' 忠孝 ' }] });
    expect(ids(has.sections)).toEqual([['b']]);
    const hasNot = buildListView(config, rows, { ...base, filters: [{ path: ['keyword'], operator: 'not_contains', value: '路' }] });
    expect(hasNot.shown).toBe(0);
  });
  it('條件之間是「且」', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING };
    const r = buildListView(config, rows, {
      ...base,
      filters: [
        { path: ['status'], operator: 'is_any_of', value: ['draft', 'active'] },
        { path: ['tag'], operator: 'is_any_of', value: ['住宅'] },
      ],
    });
    expect(ids(r.sections)).toEqual([['b', 'a']]);
  });
  it('值是空的條件（還沒選完）與指到不存在欄位的條件都不篩掉任何列', () => {
    const base = { ...defaultViewState(config), groupBy: NO_GROUPING };
    const r = buildListView(config, rows, {
      ...base,
      filters: [
        { path: ['tag'], operator: 'is_any_of', value: [] },
        { path: ['keyword'], operator: 'contains', value: '  ' },
        { path: ['ghost'], operator: 'is_any_of', value: ['x'] },
      ],
    });
    expect(r.shown).toBe(4);
  });
  it('hidden 是被篩選隱藏的列數', () => {
    const r = buildListView(config, rows, { ...defaultViewState(config), filters: [{ path: ['status'], operator: 'is_any_of', value: ['done'] }] });
    expect({ shown: r.shown, total: r.total, hidden: r.hidden }).toEqual({ shown: 1, total: 4, hidden: 3 });
  });
  it('不認得的 groupBy 與 orderBy 退回預設，不會壞掉', () => {
    const r = buildListView(config, rows, { ...defaultViewState(config), groupBy: 'ghost', orderBy: 'ghost' });
    expect(r.sections.map((s) => s.key)).toEqual(['draft', 'active', 'done', OTHER_GROUP_KEY]);
  });
  it('沒有 isArchived 的列表不受 showArchived 影響', () => {
    const r = buildListView({ ...config, isArchived: undefined }, rows, { ...defaultViewState(config), groupBy: NO_GROUPING });
    expect(r.total).toBe(5);
  });
  it('不改動傳入的列與狀態', () => {
    const copy = [...rows];
    const state = { ...defaultViewState(config), orderBy: 'rent' };
    buildListView(config, rows, state);
    expect(rows).toEqual(copy);
    expect(state.orderBy).toBe('rent');
  });
});

describe('presetCounts', () => {
  it('每個預設檢視各自通過的列數，用該檢視自己的條件', () => {
    expect(presetCounts(config, rows, defaultViewState(config))).toEqual({ all: 4, open: 2 });
  });
});

describe('parseViewState', () => {
  const base = defaultViewState(config);
  it('空值或壞掉的 JSON 退回預設', () => {
    expect(parseViewState(config, null, base)).toEqual(base);
    expect(parseViewState(config, '{oops', base)).toEqual(base);
  });
  it('認得的欄位採用，不認得的值退回預設，缺少的欄位補預設', () => {
    const raw = JSON.stringify({ groupBy: 'ghost', orderBy: 'rent', direction: 'desc', columns: ['tags', 'ghost'], showEmptyGroups: true });
    expect(parseViewState(config, raw, base)).toEqual({ ...base, orderBy: 'rent', direction: 'desc', columns: ['tags'], showEmptyGroups: true });
  });
  it('不分組是合法的 groupBy', () => {
    expect(parseViewState(config, JSON.stringify({ groupBy: NO_GROUPING }), base).groupBy).toBe(NO_GROUPING);
  });
  it('瀏覽器存的設定不含篩選：filters 一律用傳入的預設，不讀存檔', () => {
    const raw = JSON.stringify({ filters: [{ path: ['status'], operator: 'is_any_of', value: ['done'] }] });
    expect(parseViewState(config, raw, base).filters).toEqual([]);
  });
});
