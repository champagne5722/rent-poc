import { describe, expect, it } from 'vitest';
import { registerPropertyPlacement } from './owner-overview-register-entry';

// 資產總覽「登錄物件」入口的位置（MIL-268）。

describe('登錄物件入口的位置', () => {
  it('沒有物件、沒有委託管理案件：在空狀態裡，主要按鈕', () => {
    expect(registerPropertyPlacement({ rowCount: 0, hasMandates: false, canRegister: true })).toBe('empty_state');
  });

  it('已有物件：放在頁首右側', () => {
    expect(registerPropertyPlacement({ rowCount: 1, hasMandates: false, canRegister: true })).toBe('header');
    expect(registerPropertyPlacement({ rowCount: 12, hasMandates: true, canRegister: true })).toBe('header');
  });

  it('沒有物件但有委託管理案件：頁面只留委託管理，沒有登錄入口', () => {
    expect(registerPropertyPlacement({ rowCount: 0, hasMandates: true, canRegister: true })).toBeNull();
  });

  it('沒有登錄物件的權限：三種情況都沒有入口（#288）', () => {
    expect(registerPropertyPlacement({ rowCount: 0, hasMandates: false, canRegister: false })).toBeNull();
    expect(registerPropertyPlacement({ rowCount: 3, hasMandates: false, canRegister: false })).toBeNull();
    expect(registerPropertyPlacement({ rowCount: 3, hasMandates: true, canRegister: false })).toBeNull();
  });
});
