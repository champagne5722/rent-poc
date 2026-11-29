// @vitest-environment node
import { describe, expect, it } from 'vitest';
import { EXTERNAL_COMPLETION_NOTE_MAX, EXTERNAL_COMPLETION_SCAN_MAX_BYTES } from '@/lib/inspection-external-completion/types';
import { EXTERNAL_COMPLETION_FIELD_ERRORS } from '@/lib/labels/inspection-external-completion-labels';
import {
  emptyExternalCompletionForm,
  externalCompletionAriaProps,
  firstExternalCompletionError,
  hasExternalCompletionErrors,
  todayInTaipei,
  toExternalCompletionFormData,
  validateExternalCompletion,
  validateScan,
} from './external-completion-form';

// 「記錄證明在系統外完成」表單的檢查（MIL-254 畫面段）。

const TODAY = '2026-11-29';
const form = (patch: Partial<ReturnType<typeof emptyExternalCompletionForm>> = {}) => ({ ...emptyExternalCompletionForm(TODAY), note: '紙本已簽', ...patch });

describe('日期', () => {
  it('預設今天，通過', () => {
    expect(validateExternalCompletion(form(), TODAY)).toEqual({});
  });

  it('今天以前通過，晚於今天不通過', () => {
    expect(validateExternalCompletion(form({ completedOn: '2026-11-01' }), TODAY)).toEqual({});
    expect(validateExternalCompletion(form({ completedOn: '2026-11-30' }), TODAY).completedOn).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.completedOnFuture);
  });

  it('空白與不存在的日期不通過', () => {
    expect(validateExternalCompletion(form({ completedOn: '' }), TODAY).completedOn).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.completedOnRequired);
    expect(validateExternalCompletion(form({ completedOn: '2026-02-30' }), TODAY).completedOn).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.completedOnRequired);
  });

  it('台北時間的今天：UTC 16:00 已經是台北隔天', () => {
    expect(todayInTaipei(new Date('2026-11-29T15:59:00.000Z'))).toBe('2026-11-29');
    expect(todayInTaipei(new Date('2026-11-29T16:00:00.000Z'))).toBe('2026-11-30');
  });
});

describe('備註', () => {
  it('必填，只有空白不通過', () => {
    expect(validateExternalCompletion(form({ note: '' }), TODAY).note).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.noteRequired);
    expect(validateExternalCompletion(form({ note: '  \n ' }), TODAY).note).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.noteRequired);
  });

  it('200 字通過，201 字不通過，用字元計算', () => {
    expect(validateExternalCompletion(form({ note: '字'.repeat(EXTERNAL_COMPLETION_NOTE_MAX) }), TODAY)).toEqual({});
    expect(validateExternalCompletion(form({ note: '字'.repeat(EXTERNAL_COMPLETION_NOTE_MAX + 1) }), TODAY).note).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.noteTooLong(EXTERNAL_COMPLETION_NOTE_MAX));
    // 一個字元兩個 UTF-16 單位的字，算一個字
    expect(validateExternalCompletion(form({ note: '𠀀'.repeat(EXTERNAL_COMPLETION_NOTE_MAX) }), TODAY)).toEqual({});
  });

  it('前後空白不算字數', () => {
    expect(validateExternalCompletion(form({ note: ` ${'字'.repeat(EXTERNAL_COMPLETION_NOTE_MAX)} ` }), TODAY)).toEqual({});
  });
});

describe('掃描檔', () => {
  it('選填：沒有檔案通過', () => {
    expect(validateScan(null)).toBeUndefined();
  });

  it('只收 PDF', () => {
    expect(validateScan({ type: 'application/pdf', size: 1000 })).toBeUndefined();
    expect(validateScan({ type: 'image/png', size: 1000 })).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.scanType);
    expect(validateScan({ type: '', size: 1000 })).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.scanType);
  });

  it('10 MB 以內通過，超過不通過', () => {
    expect(validateScan({ type: 'application/pdf', size: EXTERNAL_COMPLETION_SCAN_MAX_BYTES })).toBeUndefined();
    expect(validateScan({ type: 'application/pdf', size: EXTERNAL_COMPLETION_SCAN_MAX_BYTES + 1 })).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.scanSize);
  });

  it('錯誤進表單檢查的結果', () => {
    const big = new File([new Uint8Array(4)], 'a.png', { type: 'image/png' });
    expect(validateExternalCompletion(form({ scan: big }), TODAY).scan).toBe(EXTERNAL_COMPLETION_FIELD_ERRORS.scanType);
  });
});

describe('錯誤的彙整', () => {
  it('第一個錯誤依畫面由上到下', () => {
    const errors = validateExternalCompletion(form({ completedOn: '', note: '' }), TODAY);
    expect(hasExternalCompletionErrors(errors)).toBe(true);
    expect(firstExternalCompletionError(errors)).toBe('completedOn');
    expect(firstExternalCompletionError({ note: 'x' })).toBe('note');
    expect(firstExternalCompletionError({})).toBeNull();
    expect(hasExternalCompletionErrors({})).toBe(false);
  });

  it('欄位的無障礙屬性：有錯誤時引用錯誤文字，並保留提示', () => {
    expect(externalCompletionAriaProps('f', '請填備註。', true)).toEqual({ 'aria-invalid': true, 'aria-describedby': 'f-error f-hint' });
    expect(externalCompletionAriaProps('f', undefined, true)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': 'f-hint' });
    expect(externalCompletionAriaProps('f', undefined, false)).toEqual({ 'aria-invalid': undefined, 'aria-describedby': undefined });
  });
});

describe('送出的本文', () => {
  it('欄位名稱照資料段：completedOn、note、scan。備註去掉前後空白', () => {
    const scan = new File([new Uint8Array([0x25, 0x50, 0x44, 0x46])], '證明.pdf', { type: 'application/pdf' });
    const data = toExternalCompletionFormData(form({ note: '  紙本已簽  ', scan }));
    expect(data.get('completedOn')).toBe(TODAY);
    expect(data.get('note')).toBe('紙本已簽');
    expect((data.get('scan') as File).name).toBe('證明.pdf');
  });

  it('沒有掃描檔時不帶 scan 欄位', () => {
    expect(toExternalCompletionFormData(form()).has('scan')).toBe(false);
  });
});
