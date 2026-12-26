import { describe, expect, it } from 'vitest';
import { PREMISES_MARK_LIMITS, parsePremisesMark } from './parse';

// 登記標示的形狀檢查（#1480，規格 #1478 第 4 點）。只檢查形狀與範圍，不檢查填沒填齊。

const FULL = {
  noDoorplate: true,
  houseTaxNo: 'A1234567890',
  landSection: '龍泉段',
  landSubSection: '一小段',
  landLotNos: '123、124-1',
  exclusiveArea: 98.76,
  mainFloors: [
    { floor: '三層', area: 80.5 },
    { floor: '四層', area: 18.26 },
  ],
  mainUse: '住家用',
  accessoryBuildings: [{ use: '陽台', area: 6.2 }],
  commonParts: [{ buildingNo: '01234-000', rightsScope: '10000 分之 123', area: 12.34 }],
  hasParking: true,
  carSpaces: 1,
  motorcycleSpaces: 2,
  carParking: { level: 'below', floor: '地下二層', kind: 'mechanical', spaceNo: '45' },
  motorcycleParking: { level: 'above', floor: '一層', spaceNo: 'M12' },
};

const ok = (input: unknown) => {
  const r = parsePremisesMark(input);
  if (!r.ok) throw new Error(`預期通過，得到 ${r.field}：${r.error}`);
  return r.value;
};
const bad = (input: unknown) => {
  const r = parsePremisesMark(input);
  if (r.ok) throw new Error(`預期不通過，得到 ${JSON.stringify(r.value)}`);
  return r;
};

describe('parsePremisesMark：合法的內容', () => {
  it('完整的一份原樣保留', () => {
    expect(ok(FULL)).toEqual(FULL);
  });

  it('空物件合法：全部選填', () => {
    expect(ok({})).toEqual({});
  });

  it('只填一部分合法', () => {
    expect(ok({ landSection: '龍泉段', hasParking: false })).toEqual({ landSection: '龍泉段', hasParking: false });
  });

  it('文字去掉前後空白；空字串視為沒填', () => {
    expect(ok({ landSection: '  龍泉段 ', landSubSection: '', mainUse: '   ' })).toEqual({ landSection: '龍泉段' });
  });

  it('null 視為沒填', () => {
    expect(ok({ landSection: null, exclusiveArea: null, mainFloors: null, carParking: null })).toEqual({});
  });

  it('停車位的位置能只填一部分', () => {
    expect(ok({ carParking: { floor: '地下一層' }, motorcycleParking: {} })).toEqual({ carParking: { floor: '地下一層' }, motorcycleParking: {} });
  });

  it('個數 0 合法', () => {
    expect(ok({ carSpaces: 0, motorcycleSpaces: 0 })).toEqual({ carSpaces: 0, motorcycleSpaces: 0 });
  });

  it('空清單合法', () => {
    expect(ok({ mainFloors: [], accessoryBuildings: [], commonParts: [] })).toEqual({ mainFloors: [], accessoryBuildings: [], commonParts: [] });
  });
});

describe('parsePremisesMark：不認得的鍵被丟掉', () => {
  it('最上層', () => {
    expect(ok({ landSection: '龍泉段', rightsScope: '全部', __proto__x: 1 })).toEqual({ landSection: '龍泉段' });
  });

  it('清單的每一列與停車位的位置', () => {
    expect(
      ok({
        mainFloors: [{ floor: '一層', area: 10, note: 'x' }],
        carParking: { floor: '一層', color: '紅' },
        motorcycleParking: { spaceNo: '1', kind: 'flat' },
      }),
    ).toEqual({ mainFloors: [{ floor: '一層', area: 10 }], carParking: { floor: '一層' }, motorcycleParking: { spaceNo: '1' } });
  });
});

describe('parsePremisesMark：形狀或範圍錯誤', () => {
  it.each([
    ['不是物件', null, 'mark'],
    ['陣列', [], 'mark'],
    ['字串', '龍泉段', 'mark'],
  ])('%s', (_name, input, field) => {
    expect(bad(input).field).toBe(field);
  });

  it.each([
    ['exclusiveArea', 0],
    ['exclusiveArea', -1],
    ['exclusiveArea', Number.NaN],
    ['exclusiveArea', '98'],
    ['exclusiveArea', PREMISES_MARK_LIMITS.areaMax + 1],
  ])('面積不大於 0 或不是數字：%s = %s', (field, value) => {
    expect(bad({ [field]: value }).field).toBe(field);
  });

  it.each([
    ['carSpaces', -1],
    ['carSpaces', 1.5],
    ['motorcycleSpaces', '2'],
    ['motorcycleSpaces', PREMISES_MARK_LIMITS.spacesMax + 1],
  ])('個數不是 0 以上的整數：%s = %s', (field, value) => {
    expect(bad({ [field]: value }).field).toBe(field);
  });

  it.each([
    ['noDoorplate', 'true'],
    ['hasParking', 1],
  ])('是非題不是布林值：%s', (field, value) => {
    expect(bad({ [field]: value }).field).toBe(field);
  });

  it('文字超過上限', () => {
    expect(bad({ landSection: '段'.repeat(PREMISES_MARK_LIMITS.textMax + 1) }).field).toBe('landSection');
    expect(ok({ landSection: '段'.repeat(PREMISES_MARK_LIMITS.textMax) }).landSection).toHaveLength(PREMISES_MARK_LIMITS.textMax);
  });

  it('地號的上限比一般文字長：多筆寫在同一格', () => {
    const lots = '1'.repeat(PREMISES_MARK_LIMITS.landLotNosMax);
    expect(ok({ landLotNos: lots }).landLotNos).toBe(lots);
    expect(bad({ landLotNos: `${lots}1` }).field).toBe('landLotNos');
  });

  it('文字不是字串', () => {
    expect(bad({ mainUse: 3 }).field).toBe('mainUse');
  });

  it('清單超過上限', () => {
    const rows = Array.from({ length: PREMISES_MARK_LIMITS.listMax + 1 }, (_, i) => ({ floor: `${i + 1}層`, area: 1 }));
    expect(bad({ mainFloors: rows }).field).toBe('mainFloors');
    expect(ok({ mainFloors: rows.slice(1) }).mainFloors).toHaveLength(PREMISES_MARK_LIMITS.listMax);
  });

  it('清單不是陣列', () => {
    expect(bad({ commonParts: { buildingNo: '1' } }).field).toBe('commonParts');
  });

  it('清單的一列缺欄位或欄位錯誤：回報清單與列的位置', () => {
    expect(bad({ mainFloors: [{ floor: '一層', area: 10 }, { floor: '二層' }] })).toMatchObject({ field: 'mainFloors', rowIndex: 1 });
    expect(bad({ accessoryBuildings: [{ use: '', area: 3 }] })).toMatchObject({ field: 'accessoryBuildings', rowIndex: 0 });
    expect(bad({ commonParts: [{ buildingNo: '01234-000', rightsScope: '全部', area: 0 }] })).toMatchObject({ field: 'commonParts', rowIndex: 0 });
    expect(bad({ mainFloors: ['一層'] })).toMatchObject({ field: 'mainFloors', rowIndex: 0 });
  });

  it('停車位的位置值不在選項內', () => {
    expect(bad({ carParking: { level: 'roof' } }).field).toBe('carParking');
    expect(bad({ carParking: { kind: 'tower' } }).field).toBe('carParking');
    expect(bad({ motorcycleParking: { level: 1 } }).field).toBe('motorcycleParking');
    expect(bad({ carParking: '地下一層' }).field).toBe('carParking');
  });

  it('面積最多兩位小數（#1492）：超過時寫明是哪一項、哪一列，不四捨五入', () => {
    expect(bad({ exclusiveArea: 45.678 })).toMatchObject({ field: 'exclusiveArea', error: '專有部分面積共計最多兩位小數' });
    expect(bad({ exclusiveArea: 0.001 }).error).toBe('專有部分面積共計最多兩位小數');
    expect(bad({ mainFloors: [{ floor: '一層', area: 10.25 }, { floor: '二層', area: 10.255 }] })).toMatchObject({ field: 'mainFloors', rowIndex: 1, error: '主建物各層面積第 2 列的面積最多兩位小數' });
    expect(bad({ accessoryBuildings: [{ use: '陽台', area: 1.005 }] })).toMatchObject({ field: 'accessoryBuildings', rowIndex: 0 });
    expect(bad({ commonParts: [{ buildingNo: '01234-000', rightsScope: '全部', area: 1.234 }] })).toMatchObject({ field: 'commonParts', rowIndex: 0 });
    for (const area of [0.01, 0.07, 1.1, 8.29, 45.67, 1005.35, 999999.99, 20]) expect(ok({ exclusiveArea: area }).exclusiveArea).toBe(area);
  });

  it('更早的範本版本照舊（#1492）：呼叫端指定不限小數位時原樣收下', () => {
    const mark = { exclusiveArea: 45.678, mainFloors: [{ floor: '一層', area: 10.255 }] };
    expect(parsePremisesMark(mark, { anyDecimals: true })).toEqual({ ok: true, value: mark });
  });

  it('錯誤訊息是中文，指出哪一項', () => {
    expect(bad({ exclusiveArea: 0 }).error).toContain('專有部分面積共計');
  });
});
