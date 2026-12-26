import { describe, expect, it } from 'vitest';
import { failurePlacements } from './owner-flow-alerts';

// 屋主處理申請：失敗提示放哪裡（#1538 第二輪審查）。對應的按鈕還在畫面上時放在按鈕旁邊；
// 按鈕因狀態改變而消失時，提示改放標題下方一直在頁面上的區塊，不能跟著消失。兩處不同時顯示。

const none = { withdrawError: null, withdrawVisible: true, endError: null, endVisible: true, panelAlert: null };

describe('失敗提示的位置（failurePlacements）', () => {
  it('沒有失敗：哪裡都不顯示', () => {
    expect(failurePlacements(none)).toEqual({ withdrawBeside: null, endBeside: null, top: null });
  });

  it('按鈕還在：提示放在按鈕旁邊，標題下方沒有', () => {
    expect(failurePlacements({ ...none, withdrawError: '收回失敗。' })).toEqual({ withdrawBeside: '收回失敗。', endBeside: null, top: null });
    expect(failurePlacements({ ...none, endError: '結束失敗。' })).toEqual({ withdrawBeside: null, endBeside: '結束失敗。', top: null });
  });

  it('按鈕不在了（結束失敗後狀態已是 ended）：提示改放標題下方，不再放按鈕旁邊', () => {
    expect(failurePlacements({ ...none, endError: '申請的狀態已改變。', endVisible: false })).toEqual({ withdrawBeside: null, endBeside: null, top: '申請的狀態已改變。' });
    expect(failurePlacements({ ...none, withdrawError: '收回失敗。', withdrawVisible: false }).top).toBe('收回失敗。');
  });

  it('謄本區塊交上來的提示放標題下方；標題下方同時只顯示一則，謄本的優先', () => {
    expect(failurePlacements({ ...none, panelAlert: '已送出。畫面已更新為最新狀態。' }).top).toBe('已送出。畫面已更新為最新狀態。');
    const both = failurePlacements({ ...none, panelAlert: '謄本', endError: '結束', endVisible: false, withdrawError: '收回', withdrawVisible: false });
    expect(both.top).toBe('謄本');
    expect(failurePlacements({ ...none, endError: '結束', endVisible: false, withdrawError: '收回', withdrawVisible: false }).top).toBe('收回');
  });
});
