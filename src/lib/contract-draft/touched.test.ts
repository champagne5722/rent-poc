import { describe, expect, it } from 'vitest';
import { touchedAfterBlur, touchedAfterEdit } from './touched';

// 欄位旁的錯誤只在離開欄位後顯示（#1281）：輸入中不顯示新的錯誤。

describe('touched', () => {
  it('離開欄位：加入', () => {
    expect([...touchedAfterBlur(new Set(['a']), 'b')].sort()).toEqual(['a', 'b']);
  });
  it('重新輸入：打字時先收掉這一欄的錯誤，其他欄不動', () => {
    expect([...touchedAfterEdit(new Set(['a', 'b']), 'b')]).toEqual(['a']);
  });
  it('沒有變動時回傳同一份，不觸發重繪', () => {
    const set = new Set(['a']);
    expect(touchedAfterBlur(set, 'a')).toBe(set);
    expect(touchedAfterEdit(set, 'z')).toBe(set);
  });
});
