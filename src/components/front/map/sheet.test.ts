import { describe, expect, it } from 'vitest';
import { SHEET_AT } from './SearchResults';
import { SHEET_HALF, SHEET_PEEK, sheetTop, snapSheet, stepSheet, tapSheet } from './sheet';

describe('列表面板的三種高度', () => {
  it('一直按把手，三種高度都會出現', () => {
    expect(tapSheet('half')).toBe('list');
    expect(tapSheet('list')).toBe('map');
    expect(tapSheet('map')).toBe('half');
  });
  it('方向鍵往上或往下一格，到底就不動', () => {
    expect([stepSheet('map', 'up'), stepSheet('half', 'up'), stepSheet('list', 'up')]).toEqual(['half', 'list', 'list']);
    expect([stepSheet('list', 'down'), stepSheet('half', 'down'), stepSheet('map', 'down')]).toEqual(['half', 'map', 'map']);
  });
  it('收到底時留下 84px，整頁列表時貼齊頂端', () => {
    expect([sheetTop('map', 700), sheetTop('half', 700), sheetTop('list', 700)]).toEqual([616, 329, 0]);
  });
  it('畫面的 class 和拖動用的數字相同', () => {
    expect(SHEET_AT.half).toBe(`translate-y-[${SHEET_HALF * 100}%]`);
    expect(SHEET_AT.map).toBe(`translate-y-[calc(100%-${SHEET_PEEK}px)]`);
  });
  it('放開時停在拖動方向上最近的一格；只動一點點就回到原位', () => {
    expect(snapSheet('half', 250, 700)).toBe('list');
    expect(snapSheet('half', 400, 700)).toBe('map');
    expect(snapSheet('half', 320, 700)).toBe('half');
  });
  it('從整頁列表一次拖到底，直接變成整張地圖', () => {
    expect(snapSheet('list', 600, 700)).toBe('map');
    expect(snapSheet('list', 200, 700)).toBe('half');
  });
});
