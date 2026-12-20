// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { UNSETTLED_REASON_MAX } from '@/lib/case-settlement/types';
import { emptyCloseForm, firstCloseError, toCloseFormData, validateClose, type CloseForm } from './settlement-close';

// 結案表單（#1043，API 在 #1038 的 R2）：押金餘額不是 0 時必填未結原因，最多 200 字。

const TODAY = '2026-12-21';
const form = (over: Partial<CloseForm> = {}): CloseForm => ({ ...emptyCloseForm(TODAY), note: '押金已退還', ...over });

describe('檢查', () => {
  it('押金餘額是 0：不要求未結原因', () => {
    expect(validateClose(form(), TODAY, false)).toEqual({});
  });
  it('押金餘額不是 0：沒填未結原因不通過，只有空白也不通過', () => {
    expect(validateClose(form(), TODAY, true).unsettledReason).toBeTruthy();
    expect(validateClose(form({ unsettledReason: '  ' }), TODAY, true).unsettledReason).toBeTruthy();
  });
  it('未結原因最多 200 字：200 字通過，201 字不通過（以字元計）', () => {
    expect(validateClose(form({ unsettledReason: '字'.repeat(UNSETTLED_REASON_MAX) }), TODAY, true)).toEqual({});
    expect(validateClose(form({ unsettledReason: '字'.repeat(UNSETTLED_REASON_MAX + 1) }), TODAY, true).unsettledReason).toBeTruthy();
    expect(validateClose(form({ unsettledReason: '😀'.repeat(UNSETTLED_REASON_MAX) }), TODAY, true)).toEqual({});
  });
  it('不要求未結原因時，填了超過上限的字也不擋（不會送出）', () => {
    expect(validateClose(form({ unsettledReason: '字'.repeat(300) }), TODAY, false)).toEqual({});
  });
  it('沿用舊的檢查：結算日不能晚於今天、備註必填', () => {
    expect(validateClose(form({ settledOn: '2026-12-22' }), TODAY, false).settledOn).toBeTruthy();
    expect(validateClose(form({ note: '' }), TODAY, false).note).toBeTruthy();
  });
  it('第一個錯誤依畫面由上到下：結算日、備註、未結原因、證明檔', () => {
    const errors = validateClose(form({ note: '', unsettledReason: '' }), TODAY, true);
    expect(firstCloseError(errors)).toBe('note');
    expect(firstCloseError(validateClose(form({ unsettledReason: '' }), TODAY, true))).toBe('unsettledReason');
    expect(firstCloseError({})).toBeNull();
  });
});

describe('送出的本文', () => {
  it('要求未結原因時帶 unsettledReason（去掉前後空白）', () => {
    const data = toCloseFormData(form({ unsettledReason: ' 屋主扣修繕費，尚未談妥 ' }), true);
    expect(data.get('unsettledReason')).toBe('屋主扣修繕費，尚未談妥');
    expect(data.get('settledOn')).toBe(TODAY);
    expect(data.get('note')).toBe('押金已退還');
  });
  it('不要求時不帶 unsettledReason', () => {
    expect(toCloseFormData(form({ unsettledReason: '殘留' }), false).has('unsettledReason')).toBe(false);
  });
});
