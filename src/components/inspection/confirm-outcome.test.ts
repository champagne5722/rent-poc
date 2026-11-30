import { describe, expect, it } from 'vitest';
import { dialogError, shouldCloseAfterConfirm } from './confirm-outcome';

describe('確認後視窗要不要關（MIL-263 段三）', () => {
  it('回 false 是失敗，視窗維持開啟', () => {
    expect(shouldCloseAfterConfirm(false)).toBe(false);
  });

  it('回 true 或沒有回值，視窗照舊關閉', () => {
    expect(shouldCloseAfterConfirm(true)).toBe(true);
    expect(shouldCloseAfterConfirm(undefined)).toBe(true);
  });
});

describe('視窗內的錯誤', () => {
  it('這次開啟期間確認失敗，才顯示錯誤', () => {
    expect(dialogError(true, '放棄失敗，請稍後再試。')).toBe('放棄失敗，請稍後再試。');
  });

  it('沒有嘗試過的視窗不顯示，即使同一區的失敗訊息已經存在', () => {
    expect(dialogError(false, '放棄失敗，請稍後再試。')).toBeNull();
  });

  it('失敗但沒有訊息時不顯示空白的錯誤', () => {
    expect(dialogError(true, null)).toBeNull();
    expect(dialogError(true, undefined)).toBeNull();
    expect(dialogError(true, '')).toBeNull();
  });
});
