// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { blankConditionAnnex } from '../master-lease-annex';
import { blankRepairAnnex } from '../master-lease-annex/repair';
import { addExtra, chooseOption, patchEntry, patchExtra, removeExtra, setFilledOn, setValue } from './edit';

// 附件的編輯：純函式，不改傳入的物件（#862）。

describe('附件一的編輯', () => {
  it('選一個項目：同一個鍵只留一個值；傳 null 是取消', () => {
    const a = blankConditionAnnex();
    const b = chooseOption(chooseOption(a, 'leak', 'yes'), 'leak', 'no');
    expect(b.choices).toEqual({ leak: 'no' });
    expect(chooseOption(b, 'leak', null).choices).toEqual({});
    expect(a.choices).toEqual({});
  });

  it('取消勾選時，同一個鍵的數量一起清掉', () => {
    const on = setValue(chooseOption(blankConditionAnnex(), 'equipment:冷氣', 'on'), 'equipment:冷氣', '2');
    expect(chooseOption(on, 'equipment:冷氣', null).values).toEqual({});
  });

  it('填文字與填表日期', () => {
    const a = setFilledOn(setValue(blankConditionAnnex(), 'rooms', '3'), '2026-12-18');
    expect(a.values).toEqual({ rooms: '3' });
    expect(a.filledOn).toBe('2026-12-18');
  });
});

describe('附件三的編輯', () => {
  it('官方列出的設備用「區域:設備」當鍵，只改指定的欄位', () => {
    const a = patchEntry(patchEntry(blankRepairAnnex(), '室外:大門', { handover: 'as_is' }), '室外:大門', { cost: 'lessor' });
    expect(a.entries['室外:大門']).toEqual({ handover: 'as_is', cost: 'lessor' });
  });

  it('自己加的設備：新增、修改、移除', () => {
    let a = addExtra(addExtra(blankRepairAnnex()));
    expect(a.extras).toEqual([{ item: '' }, { item: '' }]);
    a = patchExtra(a, 1, { item: '電動窗簾', cost: 'operator' });
    expect(a.extras[1]).toEqual({ item: '電動窗簾', cost: 'operator' });
    a = removeExtra(a, 0);
    expect(a.extras).toEqual([{ item: '電動窗簾', cost: 'operator' }]);
  });
});
