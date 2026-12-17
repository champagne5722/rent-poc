import { describe, expect, it } from 'vitest';
import { compareHandoverRecords } from '../tenancy-records';
import {
  applyDraftPatch,
  isCalendarDate,
  missingForSubmit,
  parseDraftPatch,
  parseSupplement,
  patchedFields,
  snapshotEquipmentRows,
  toComparableContent,
} from './content';
import type { InspectionRow } from './types';

const ROWS: InspectionRow[] = [
  { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 1, repair: 'landlord', condition: '', note: '' },
  { rowNo: 1, movableId: '01MVB00000000000008SVA5X92', provider: 'host', name: '冰箱', quantity: 1, repair: 'tenant', condition: '', note: '' },
];
const BASE = { inspectedOn: null, meters: { electricity: null, gas: null, water: null }, rows: ROWS, note: '' };

describe('snapshotEquipmentRows', () => {
  it('rowNo 是設備附件陣列的 0 起算索引，狀態與備註從空字串開始', () => {
    const rows = snapshotEquipmentRows({
      equipmentAnnex: [
        { movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '品牌甲' },
        { movableId: '01MVB0000000000000PE6K28Z4', provider: 'host', name: '洗衣機', quantity: 1, repair: 'tenant', note: '' },
      ],
    });
    expect(rows).toEqual([
      { rowNo: 0, movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', condition: '', note: '' },
      { rowNo: 1, movableId: '01MVB0000000000000PE6K28Z4', provider: 'host', name: '洗衣機', quantity: 1, repair: 'tenant', condition: '', note: '' },
    ]);
  });

  it('缺少動產編號或提供者的附件列：丟錯，不默默少列一項', () => {
    const row = { name: '冷氣', quantity: 1, repair: 'landlord', note: '' };
    for (const bad of [row, { ...row, movableId: '01MVB0000000000000BHVEJFKE' }, { ...row, provider: 'host' }]) {
      expect(() => snapshotEquipmentRows({ equipmentAnnex: [bad] as never })).toThrow(/動產編號與提供者/);
    }
  });

  it('沒有設備附件是 0 列；超過 100 列回 null', () => {
    expect(snapshotEquipmentRows({})).toEqual([]);
    const many = Array.from({ length: 101 }, (_, i) => ({ movableId: `01MVB${String(i).padStart(21, '0')}`, provider: 'host' as const, name: `設備${i}`, quantity: 1, repair: 'landlord' as const, note: '' }));
    expect(snapshotEquipmentRows({ equipmentAnnex: many })).toBeNull();
  });

  it('入住與退租用同一份合約快照，rowNo 對得上：逐列對照沒有差異', () => {
    const fields = { equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host' as const, name: '冷氣', quantity: 1, repair: 'landlord' as const, note: '' }] };
    const moveIn = applyDraftPatch({ ...BASE, rows: snapshotEquipmentRows(fields)! }, { rows: [{ rowNo: 0, condition: '正常' }] })!;
    const moveOut = applyDraftPatch({ ...BASE, rows: snapshotEquipmentRows(fields)! }, { rows: [{ rowNo: 0, condition: '正常' }] })!;
    const result = compareHandoverRecords(toComparableContent(moveIn), toComparableContent(moveOut));
    expect(result.hasRowDifferences).toBe(false);
    expect(result.rows).toEqual([{ kind: 'unchanged', rowNo: 0, name: '冷氣', condition: '正常' }]);
  });
});

describe('isCalendarDate', () => {
  it.each([
    ['2026-11-29', true],
    ['2024-02-29', true],
    ['2026-02-29', false],
    ['2026-13-01', false],
    ['2026-1-1', false],
    ['20261129', false],
  ])('%s → %s', (value, expected) => {
    expect(isCalendarDate(value)).toBe(expected);
  });
});

describe('parseDraftPatch', () => {
  it('空物件是合法的修改（什麼都不改）', () => {
    expect(parseDraftPatch({})).toEqual({ ok: true, value: {} });
  });

  it('收下完整的修改，文字去掉前後空白', () => {
    const result = parseDraftPatch({
      inspectedOn: '2026-11-29',
      meters: { electricity: 100.5, gas: 0, water: null },
      rows: [{ rowNo: 1, condition: ' 正常 ', note: ' 無 ' }],
      note: ' 備註 ',
    });
    expect(result).toEqual({
      ok: true,
      value: { inspectedOn: '2026-11-29', meters: { electricity: 100.5, gas: 0, water: null }, rows: [{ rowNo: 1, condition: '正常', note: '無' }], note: '備註' },
    });
  });

  it.each([
    ['不是物件', 'x'],
    ['陣列', []],
    ['未知欄位', { kind: 'move_out' }],
    ['日期格式', { inspectedOn: '11/29' }],
    ['度數是字串', { meters: { gas: '1' } }],
    ['度數是 NaN', { meters: { gas: Number.NaN } }],
    ['度數超過上限', { meters: { gas: 1e10 } }],
    ['度數小數過多', { meters: { gas: 0.0001 } }],
    ['設備列是物件', { rows: {} }],
    ['設備列缺 rowNo', { rows: [{ condition: '正常' }] }],
    ['設備列改名稱', { rows: [{ rowNo: 0, name: 'x' }] }],
    ['狀態太長', { rows: [{ rowNo: 0, condition: 'x'.repeat(101) }] }],
    ['備註太長', { note: 'x'.repeat(2001) }],
  ])('拒絕：%s', (_name, input) => {
    expect(parseDraftPatch(input).ok).toBe(false);
  });
});

describe('applyDraftPatch', () => {
  it('只改指定的欄位，不改動輸入', () => {
    const before = JSON.stringify(BASE);
    const next = applyDraftPatch(BASE, { meters: { gas: 5 }, rows: [{ rowNo: 1, condition: '壞' }] })!;
    expect(next.meters).toEqual({ electricity: null, gas: 5, water: null });
    expect(next.rows[0]).toEqual(ROWS[0]);
    expect(next.rows[1]).toMatchObject({ rowNo: 1, name: '冰箱', condition: '壞' });
    expect(JSON.stringify(BASE)).toBe(before);
  });

  it('null 可以清掉度數與日期', () => {
    const next = applyDraftPatch({ ...BASE, inspectedOn: '2026-11-29', meters: { electricity: 1, gas: 2, water: 3 } }, { inspectedOn: null, meters: { water: null } })!;
    expect(next.inspectedOn).toBeNull();
    expect(next.meters).toEqual({ electricity: 1, gas: 2, water: null });
  });

  it('rowNo 不存在回 null', () => {
    expect(applyDraftPatch(BASE, { rows: [{ rowNo: 5, condition: 'x' }] })).toBeNull();
  });
});

describe('patchedFields', () => {
  it('只列欄位名稱，不含內容', () => {
    expect(patchedFields({ inspectedOn: null, meters: { gas: 1 }, rows: [{ rowNo: 0 }], note: 'x' })).toEqual(['inspectedOn', 'meters.gas', 'rows', 'note']);
    expect(patchedFields({})).toEqual([]);
  });
});

describe('missingForSubmit', () => {
  it('什麼都沒填：日期、電表、瓦斯表、設備列狀態都缺，水表與照片不必', () => {
    expect(missingForSubmit(BASE)).toEqual(['inspected_on', 'electricity', 'gas', 'row_condition']);
  });

  it('填齊就沒有缺。水表選填', () => {
    const full = { inspectedOn: '2026-11-29', meters: { electricity: 1, gas: 0, water: null }, rows: ROWS.map((r) => ({ ...r, condition: '正常' })) };
    expect(missingForSubmit(full)).toEqual([]);
  });

  it('度數 0 是有填（不是缺）；狀態只有空白算缺', () => {
    const rows = [{ ...ROWS[0], condition: '   ' }];
    expect(missingForSubmit({ inspectedOn: '2026-11-29', meters: { electricity: 0, gas: 0, water: null }, rows })).toEqual(['row_condition']);
  });

  it('合約沒有設備附件時不要求逐列狀態', () => {
    expect(missingForSubmit({ inspectedOn: '2026-11-29', meters: { electricity: 1, gas: 1, water: null }, rows: [] })).toEqual([]);
  });
});

describe('parseSupplement', () => {
  it('收文字，立場預設 note', () => {
    expect(parseSupplement({ body: ' 補充 ' }, false)).toEqual({ ok: true, value: { body: '補充', stance: 'note' } });
  });

  it('只有承租人能表示不同意', () => {
    expect(parseSupplement({ body: 'x', stance: 'disagree' }, true)).toEqual({ ok: true, value: { body: 'x', stance: 'disagree' } });
    expect(parseSupplement({ body: 'x', stance: 'disagree' }, false).ok).toBe(false);
  });

  it.each([[{}], [{ body: 1 }], [{ body: '  ' }], [{ body: 'x'.repeat(2001) }], [{ body: 'x', stance: 'reject' }]])('拒絕 %j', (input) => {
    expect(parseSupplement(input, true).ok).toBe(false);
  });
});
