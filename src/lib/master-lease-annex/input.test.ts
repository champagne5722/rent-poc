import { describe, expect, it } from 'vitest';
import { blankConditionAnnex } from './index';
import { annexInputError } from './input';
import { blankRepairAnnex } from './repair';

// 存草稿時的附件格式與長度檢查（#862）。只檢查形狀，填沒填完由送簽前的檢核擋。

describe('附件一的格式', () => {
  it('沒有帶、空白表單、填了一部分都通過', () => {
    expect(annexInputError('condition', undefined)).toBeNull();
    expect(annexInputError('condition', blankConditionAnnex())).toBeNull();
    expect(annexInputError('condition', { version: 1, filledOn: '2026-12-18', choices: { leak: 'no' }, values: { buildingType: '華廈' } })).toBeNull();
  });

  it.each([
    ['不是物件', 'x'],
    ['null', null],
    ['陣列', []],
    ['缺 version', { filledOn: '', choices: {}, values: {} }],
    ['choices 不是物件', { version: 1, filledOn: '', choices: [], values: {} }],
    ['choices 的值不是字串', { version: 1, filledOn: '', choices: { leak: 1 }, values: {} }],
    ['values 的值不是字串', { version: 1, filledOn: '', choices: {}, values: { rooms: 3 } }],
    ['filledOn 不是字串', { version: 1, filledOn: 20261218, choices: {}, values: {} }],
    ['filledOn 太長', { version: 1, filledOn: '2'.repeat(11), choices: {}, values: {} }],
    ['填寫的字超過 200 字', { version: 1, filledOn: '', choices: {}, values: { buildingType: '字'.repeat(201) } }],
    ['鍵太長', { version: 1, filledOn: '', choices: { ['k'.repeat(101)]: 'on' }, values: {} }],
    ['項目過多', { version: 1, filledOn: '', choices: Object.fromEntries(Array.from({ length: 201 }, (_, i) => [`k${i}`, 'on'])), values: {} }],
  ])('不合格回 400 用的訊息：%s', (_name, value) => {
    expect(annexInputError('condition', value)).toMatch(/附件一/);
  });

  it('第 12 項「其他」設備的上限是 10,600 字，其他填寫值仍是 200 字', () => {
    const annex = (key: string, n: number) => ({ version: 1, filledOn: '', choices: {}, values: { [key]: '字'.repeat(n) } });
    expect(annexInputError('condition', annex('equipment:other', 10600))).toBeNull();
    expect(annexInputError('condition', annex('equipment:other', 10601))).toMatch(/附件一/);
    expect(annexInputError('condition', annex('equipment:冷氣', 201))).toMatch(/附件一/);
  });

  it('剛好 200 字通過', () => {
    expect(annexInputError('condition', { version: 1, filledOn: '', choices: {}, values: { buildingType: '字'.repeat(200) } })).toBeNull();
  });
});

describe('附件三的格式', () => {
  it('沒有帶、空白表單、填了一部分都通過', () => {
    expect(annexInputError('repair', undefined)).toBeNull();
    expect(annexInputError('repair', blankRepairAnnex())).toBeNull();
    expect(
      annexInputError('repair', {
        version: 1,
        entries: { '室外:大門': { quantity: '1', handover: 'as_is', damage: 'other', damageOther: '依原因判定', cost: 'lessor', note: '' } },
        extras: [{ item: '陽台欄杆', cost: 'lessor' }],
        contact: 'other',
        contactNote: '0912',
      }),
    ).toBeNull();
  });

  const base = blankRepairAnnex();
  it.each([
    ['不是物件', 7],
    ['缺 version', { entries: {}, extras: [], contact: null, contactNote: '' }],
    ['entries 不是物件', { ...base, entries: [] }],
    ['entries 的列不是物件', { ...base, entries: { 'a:b': 'x' } }],
    ['點交狀態不在選項內', { ...base, entries: { '室外:大門': { handover: 'maybe' } } }],
    ['責任歸屬不在選項內', { ...base, entries: { '室外:大門': { damage: 'someone' } } }],
    ['費用負擔不在選項內', { ...base, entries: { '室外:大門': { cost: 'someone' } } }],
    ['數量太長', { ...base, entries: { '室外:大門': { quantity: '1'.repeat(21) } } }],
    ['其他說明太長', { ...base, entries: { '室外:大門': { damageOther: '字'.repeat(101) } } }],
    ['備註太長', { ...base, entries: { '室外:大門': { note: '字'.repeat(201) } } }],
    ['備註不是字串', { ...base, entries: { '室外:大門': { note: 1 } } }],
    ['extras 不是陣列', { ...base, extras: {} }],
    ['extras 過多', { ...base, extras: Array.from({ length: 51 }, () => ({ item: 'x' })) }],
    ['extras 的設備名稱太長', { ...base, extras: [{ item: '字'.repeat(101) }] }],
    ['extras 的設備名稱不是字串', { ...base, extras: [{ item: 1 }] }],
    ['聯絡方式不在選項內', { ...base, contact: 'phone' }],
    ['聯絡方式說明太長', { ...base, contactNote: '字'.repeat(201) }],
    ['聯絡方式說明不是字串', { ...base, contactNote: 1 }],
    ['entries 過多', { ...base, entries: Object.fromEntries(Array.from({ length: 101 }, (_, i) => [`a:${i}`, {}])) }],
  ])('不合格：%s', (_name, value) => {
    expect(annexInputError('repair', value)).toMatch(/附件三/);
  });
});
