import { describe, expect, it } from 'vitest';
import type { PropertyGroup, PropertyGroupUnit } from '@/lib/types';
import {
  applyListView,
  DEFAULT_LIST_DISPLAY,
  parseListDisplay,
  rentSummary,
  sectionsOf,
  sourceLabel,
  viewCounts,
  type ListDisplay,
  type ListRule,
} from './list-view';

// 物件列表新版（#778）的篩選、分組與排序。

function unit(id: string, overrides: Partial<PropertyGroupUnit> = {}): PropertyGroupUnit {
  return {
    id,
    rental_unit_id: `ru-${id}`,
    unit: { suffix: '0000', label: null, floor: null, unit_type: 'whole', status: 'active', display_code: `F18-${id}` },
    archived_at: null,
    source: null,
    name: `物件 ${id}`,
    address: '台北市大安區和平東路二段 100 號 3 樓',
    type: '整層住家',
    size: null,
    default_rent: null,
    note: '',
    equipment: [],
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: null,
    ...overrides,
  };
}

function group(id: string, stage: PropertyGroup['stage'], units: PropertyGroupUnit[], source: PropertyGroup['source'] = null): PropertyGroup {
  return { id, verification_status: 'verified', stage, source, anchor: null, address: units[0]!.address, units };
}

const groups = [
  group('A', 'property', [unit('A', { name: '和平東路', default_rent: 30000 }), unit('A1', { type: '套房', default_rent: 12000 })]),
  group('B', 'ownership_changed', [unit('B', { name: '松仁路', address: '台北市信義區松仁路 58 號' })]),
  group('C', 'property', [unit('C', { name: '敦化南路', archived_at: '2026-11-02T00:00:00.000Z' })]),
  group('D', 'property', [unit('D', { name: '永康街', default_rent: 18000 })], { request_id: 'r1', kind: 'management' }),
];

const display = (patch: Partial<ListDisplay> = {}): ListDisplay => ({ ...DEFAULT_LIST_DISPLAY, ...patch });
const rule = (field: string, operator: string, value: unknown, negated = false): ListRule => ({ path: [field], operator, value, negated });
const ids = (rows: PropertyGroup[]) => rows.map((g) => g.id);

describe('applyListView', () => {
  it('預設不列整組都封存的物件，打開顯示已封存才列', () => {
    expect(ids(applyListView(groups, 'all', [], display()))).toEqual(['A', 'B', 'D']);
    expect(ids(applyListView(groups, 'all', [], display({ showArchived: true })))).toEqual(['A', 'B', 'C', 'D']);
  });

  it('快速檢視依階段', () => {
    expect(ids(applyListView(groups, 'ownership_changed', [], display()))).toEqual(['B']);
    expect(ids(applyListView(groups, 'property', [], display()))).toEqual(['A', 'D']);
  });

  it('條件之間是「且」，「是」與「不是」相反', () => {
    expect(ids(applyListView(groups, 'all', [rule('stage', 'is_any_of', ['property'])], display()))).toEqual(['A', 'D']);
    expect(ids(applyListView(groups, 'all', [rule('stage', 'is_none_of', ['property'])], display()))).toEqual(['B']);
    expect(ids(applyListView(groups, 'all', [rule('stage', 'is_any_of', ['property']), rule('source', 'is_any_of', ['own'])], display()))).toEqual(['A']);
  });

  it('反轉條件與「不是」等效', () => {
    expect(ids(applyListView(groups, 'all', [rule('source', 'is_any_of', ['management'], true)], display()))).toEqual(['A', 'B']);
  });

  it('型態比對組內任一個單位', () => {
    expect(ids(applyListView(groups, 'all', [rule('type', 'is_any_of', ['套房'])], display()))).toEqual(['A']);
  });

  it('關鍵字沿用名稱、地址、建號、顯示編碼的比對；不包含是反過來', () => {
    expect(ids(applyListView(groups, 'all', [rule('keyword', 'contains', '松仁')], display()))).toEqual(['B']);
    expect(ids(applyListView(groups, 'all', [rule('keyword', 'contains', 'F18-A1')], display()))).toEqual(['A']);
    expect(ids(applyListView(groups, 'all', [rule('keyword', 'not_contains', '松仁')], display()))).toEqual(['A', 'D']);
  });

  it('還沒選值的條件不篩掉任何物件', () => {
    expect(ids(applyListView(groups, 'all', [rule('stage', 'is_any_of', []), rule('keyword', 'contains', '  ')], display()))).toEqual(['A', 'B', 'D']);
  });

  it('排序：名稱、租賃單位數、租金', () => {
    expect(ids(applyListView(groups, 'all', [], display({ order: 'units' })))[0]).toBe('A');
    expect(ids(applyListView(groups, 'all', [], display({ order: 'rent' })))).toEqual(['A', 'D', 'B']);
    expect(ids(applyListView(groups, 'all', [], display({ order: 'name' })))).toHaveLength(3);
  });
});

describe('sectionsOf', () => {
  const rows = applyListView(groups, 'all', [], display());

  it('依狀態分組，預設不留空的分組', () => {
    expect(sectionsOf(rows, display()).map((s) => [s.label, ids(s.rows)])).toEqual([
      ['已成立', ['A', 'D']],
      ['所有權登記已變更', ['B']],
    ]);
  });

  it('依來源分組，空的分組依設定保留', () => {
    expect(sectionsOf(rows, display({ group: 'source', showEmptyGroups: true })).map((s) => [s.key, s.rows.length])).toEqual([
      ['own', 2],
      ['management', 1],
      ['master_lease', 0],
      ['letting_mandate', 0],
    ]);
  });

  it('不分組只有一段', () => {
    expect(sectionsOf(rows, display({ group: 'none' }))).toHaveLength(1);
  });
});

describe('其他', () => {
  it('快速檢視的數字不受條件影響，受封存設定影響', () => {
    expect(viewCounts(groups, false)).toEqual({ all: 3, property: 2, ownership_changed: 1 });
    expect(viewCounts(groups, true).all).toBe(4);
  });

  it('租金摘要取最低到最高，都沒填時是 null', () => {
    expect(rentSummary(groups[0]!)).toBe('$12,000–$30,000');
    expect(rentSummary(groups[1]!)).toBeNull();
  });

  it('來源的名稱用申請的法定名稱', () => {
    expect(sourceLabel('own')).toBe('自己登錄');
    expect(sourceLabel('master_lease')).toBe('來自住宅包租申請');
  });

  it('讀回的顯示設定壞掉或有不認得的值時用預設值', () => {
    expect(parseListDisplay(null)).toEqual(DEFAULT_LIST_DISPLAY);
    expect(parseListDisplay('{')).toEqual(DEFAULT_LIST_DISPLAY);
    expect(parseListDisplay(JSON.stringify({ group: 'nope', order: 'name', props: ['rent', 'x'] }))).toEqual({
      ...DEFAULT_LIST_DISPLAY,
      order: 'name',
      props: ['rent'],
    });
  });
});
