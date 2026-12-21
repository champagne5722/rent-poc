import { describe, expect, it } from 'vitest';
import { demoStateOf } from './demo-state';

// 應用組合示範頁的網址參數 state（#1132）：只認得三種，其餘照平常的畫面顯示。
describe('示範頁的狀態參數', () => {
  it('認得載入中、錯誤、空', () => {
    expect(['loading', 'error', 'empty'].map((s) => demoStateOf(s))).toEqual(['loading', 'error', 'empty']);
  });
  it('沒有參數、不認得的值、重複的參數，都當成平常的畫面', () => {
    for (const value of [undefined, '', 'LOADING', 'disabled', ['loading', 'error']]) expect(demoStateOf(value)).toBeUndefined();
  });
});
