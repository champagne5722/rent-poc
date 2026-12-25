import { describe, expect, it } from 'vitest';
import { missingPremisesItems, PREMISES_MARK_ITEM_LABELS } from './missing';
import type { PremisesMark } from './types';

// 「契約需要的項目還差哪幾項」（#1480，規格 #1478 第 5 點）。每一條規則一個案例。

const COMPLETE: PremisesMark = {
  landSection: '龍泉段',
  landLotNos: '123',
  exclusiveArea: 98.76,
  mainFloors: [{ floor: '三層', area: 98.76 }],
  mainUse: '住家用',
  hasParking: false,
};

const keys = (mark: PremisesMark | null) => missingPremisesItems(mark).map((i) => i.key);

describe('missingPremisesItems', () => {
  it('齊全：沒有缺的項目', () => {
    expect(keys(COMPLETE)).toEqual([]);
  });

  it('沒有資料：列出基本的必填項目，順序照欄位清單', () => {
    expect(keys(null)).toEqual(['landSection', 'landLotNos', 'exclusiveArea', 'mainFloors', 'mainUse', 'hasParking']);
    expect(keys({})).toEqual(keys(null));
  });

  it('段必填', () => {
    expect(keys({ ...COMPLETE, landSection: undefined })).toEqual(['landSection']);
  });

  it('小段得留空', () => {
    expect(keys({ ...COMPLETE, landSubSection: undefined })).toEqual([]);
  });

  it('地號必填', () => {
    expect(keys({ ...COMPLETE, landLotNos: undefined })).toEqual(['landLotNos']);
  });

  it('專有部分面積共計必填', () => {
    expect(keys({ ...COMPLETE, exclusiveArea: undefined })).toEqual(['exclusiveArea']);
  });

  it('主建物至少一層', () => {
    expect(keys({ ...COMPLETE, mainFloors: [] })).toEqual(['mainFloors']);
    expect(keys({ ...COMPLETE, mainFloors: undefined })).toEqual(['mainFloors']);
  });

  it('主建物用途必填', () => {
    expect(keys({ ...COMPLETE, mainUse: undefined })).toEqual(['mainUse']);
  });

  it('車位有無必須選', () => {
    expect(keys({ ...COMPLETE, hasParking: undefined })).toEqual(['hasParking']);
  });

  it('附屬建物與共有部分得不填', () => {
    expect(keys({ ...COMPLETE, accessoryBuildings: undefined, commonParts: undefined })).toEqual([]);
  });

  it('選有車位時，汽車與機車個數不得都是 0', () => {
    expect(keys({ ...COMPLETE, hasParking: true })).toEqual(['parkingSpaces']);
    expect(keys({ ...COMPLETE, hasParking: true, carSpaces: 0, motorcycleSpaces: 0 })).toEqual(['parkingSpaces']);
  });

  it('選有車位時，兩種個數都要填，沒有的填 0：只填一種個數也列「車位個數」，不當成 0 個（#1337）', () => {
    const car = { level: 'below', floor: '地下一層', kind: 'flat', spaceNo: '12' } as const;
    expect(keys({ ...COMPLETE, hasParking: true, carSpaces: 1, carParking: car })).toEqual(['parkingSpaces']);
    expect(keys({ ...COMPLETE, hasParking: true, motorcycleSpaces: 1, motorcycleParking: { floor: '一層', spaceNo: 'M1' } })).toEqual(['parkingSpaces']);
    expect(keys({ ...COMPLETE, hasParking: true, carSpaces: 1, motorcycleSpaces: 0, carParking: car })).toEqual([]);
    expect(PREMISES_MARK_ITEM_LABELS.parkingSpaces).toBe('車位個數');
  });

  it('選沒有車位時，不看個數與位置', () => {
    expect(keys({ ...COMPLETE, hasParking: false, carSpaces: 2 })).toEqual([]);
  });

  it('有汽車位時，地上或地下、樓層、平面或機械、編號都必填', () => {
    const car = { level: 'below', floor: '地下一層', kind: 'flat', spaceNo: '12' } as const;
    const base = { ...COMPLETE, hasParking: true, carSpaces: 1, motorcycleSpaces: 0 };
    expect(keys({ ...base, carParking: car })).toEqual([]);
    expect(keys(base)).toEqual(['carParking']);
    for (const field of ['level', 'floor', 'kind', 'spaceNo'] as const) {
      const partial = { ...car, [field]: undefined };
      expect(keys({ ...base, carParking: partial })).toEqual(['carParking']);
    }
  });

  it('有機車位時，樓層與編號必填，地上或地下得不填', () => {
    const base = { ...COMPLETE, hasParking: true, carSpaces: 0, motorcycleSpaces: 1 };
    expect(keys({ ...base, motorcycleParking: { floor: '一層', spaceNo: 'M1' } })).toEqual([]);
    expect(keys(base)).toEqual(['motorcycleParking']);
    expect(keys({ ...base, motorcycleParking: { floor: '一層' } })).toEqual(['motorcycleParking']);
    expect(keys({ ...base, motorcycleParking: { spaceNo: 'M1', level: 'above' } })).toEqual(['motorcycleParking']);
  });

  it('沒有汽車位時不要汽車位的位置；沒有機車位時不要機車位的位置', () => {
    expect(keys({ ...COMPLETE, hasParking: true, carSpaces: 0, motorcycleSpaces: 1, motorcycleParking: { floor: '一層', spaceNo: 'M1' } })).toEqual([]);
  });

  it('無門牌時，房屋稅籍編號必填', () => {
    expect(keys({ ...COMPLETE, noDoorplate: true })).toEqual(['houseTaxNo']);
    expect(keys({ ...COMPLETE, noDoorplate: true, houseTaxNo: 'A123' })).toEqual([]);
    expect(keys({ ...COMPLETE, noDoorplate: false })).toEqual([]);
  });

  it('每一項帶中文標籤，標籤照欄位清單', () => {
    expect(missingPremisesItems(null).map((i) => i.label)).toEqual(['基地坐落：段', '地號', '專有部分面積共計', '主建物各層面積', '主建物用途', '車位']);
    for (const item of missingPremisesItems({ ...COMPLETE, hasParking: true, carSpaces: 1, motorcycleSpaces: 1, noDoorplate: true })) {
      expect(item.label).toBe(PREMISES_MARK_ITEM_LABELS[item.key]);
    }
    expect(PREMISES_MARK_ITEM_LABELS.carParking).toBe('汽車停車位的位置');
  });
});
