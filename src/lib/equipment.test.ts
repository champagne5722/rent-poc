import { describe, expect, it } from 'vitest';
import { annexRowOf, contractEquipmentAnnex, equipmentListOf, formatEquipmentItem, parseEquipmentAnnex, type AnnexMovable } from './equipment';

const A = '01MVB0000000000000000000A1';
const B = '01MVB0000000000000000000B2';
const row = { movableId: A, provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' };

describe('設備清單的顯示', () => {
  it('數量 1 只寫名稱，超過 1 才加 ×N', () => {
    expect(formatEquipmentItem({ name: '冷氣', quantity: 1 })).toBe('冷氣');
    expect(formatEquipmentItem({ name: '冷氣', quantity: 3 })).toBe('冷氣 ×3');
  });

  it('同一個種類的動產合成一項，數量相加；服務只顯示名稱', () => {
    const list = equipmentListOf([
      { kindName: '冷氣', nature: 'physical', quantity: 2 },
      { kindName: '網路', nature: 'service', quantity: 1 },
      { kindName: '冷氣', nature: 'physical', quantity: 1 },
      { kindName: '網路', nature: 'service', quantity: 1 },
    ]);
    expect(list.map(formatEquipmentItem)).toEqual(['冷氣 ×3', '網路']);
  });
});

describe('動產帶入設備附件', () => {
  const movable: AnnexMovable = { movableId: A, provider: 'owner', kindName: '冷氣', model: '大金', quantity: 2, nature: 'physical' };

  it('只複製種類、型號、數量與動產編號；修繕責任預設出租人，備註是型號', () => {
    expect(annexRowOf(movable)).toEqual({ movableId: A, provider: 'owner', name: '冷氣', quantity: 2, repair: 'landlord', note: '大金' });
  });

  it('沒有型號時備註是空的；性質是服務的數量是 1', () => {
    expect(annexRowOf({ ...movable, kindName: '網路', model: null, nature: 'service', quantity: 1 })).toMatchObject({ name: '網路', quantity: 1, note: '' });
  });
});

describe('設備附件的形狀', () => {
  it('合格的列原樣讀出，項目去頭尾空白', () => {
    expect(parseEquipmentAnnex([{ ...row, name: ' 冷氣 ' }, { ...row, movableId: B, provider: 'owner', repair: 'tenant', note: '自備' }])).toEqual([
      row,
      { ...row, movableId: B, provider: 'owner', repair: 'tenant', note: '自備' },
    ]);
  });

  it.each([
    ['沒有動產編號', { ...row, movableId: undefined }],
    ['動產編號格式不對', { ...row, movableId: 'x' }],
    ['沒有提供者', { ...row, provider: undefined }],
    ['提供者不在兩種之內', { ...row, provider: 'tenant' }],
    ['名稱空白', { ...row, name: ' ' }],
    ['數量是 0', { ...row, quantity: 0 }],
    ['數量超過上限', { ...row, quantity: 10000 }],
    ['修繕責任不認得', { ...row, repair: 'nobody' }],
    ['舊形狀的字串', '冷氣 ×2'],
  ])('%s：不合格，讀合約時丟錯', (_label, bad) => {
    expect(parseEquipmentAnnex([bad])).toBeNull();
    expect(() => contractEquipmentAnnex({ equipmentAnnex: [bad] as never })).toThrow(/動產編號與提供者/);
  });

  it('同一件動產只能列一次', () => {
    expect(parseEquipmentAnnex([row, row])).toBeNull();
  });

  it('沒有附件是空陣列', () => {
    expect(contractEquipmentAnnex({})).toEqual([]);
  });
});
