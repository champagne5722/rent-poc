import { describe, expect, it } from 'vitest';
import { designSystemCssSources, readRepoFile, stripComments } from './source-scan';
import { THEME_FILE, findRawValuesInCss } from './theme-file';

// G1 的 CSS 部分（#1129、#1128 第四節）：原始值只在主題檔。
// ESLint 不讀 CSS，所以版型與組合元件旁的 CSS 由這個測試掃：不得有色碼、色彩函式、px 數值與 Tailwind 的任意值。
// tsx 的部分由 eslint-rules/ds-no-raw-values.mjs 負責。範圍清單是 eslint.config.mjs 的 designSystemScope。

describe('G1 主題檔以外的 CSS 沒有原始值', () => {
  it('範圍內的 CSS 沒有違反', () => {
    const hits: string[] = [];
    for (const file of designSystemCssSources()) {
      for (const hit of findRawValuesInCss(stripComments(readRepoFile(file)))) hits.push(`${file}:${hit}`);
    }
    expect(hits, 'G1：主題檔以外的 CSS 有色碼、px 或任意值。改法：改用 var(--語意代號)，值只放在主題檔。').toEqual([]);
  });

  it('主題檔本身有原始值：它是唯一放原始值的地方（自我檢查，證明偵測抓得到）', () => {
    expect(findRawValuesInCss(stripComments(readRepoFile(THEME_FILE))).length).toBeGreaterThan(20);
  });

  describe('故意寫錯時失敗', () => {
    it('色碼', () => {
      expect(findRawValuesInCss('.a { color: #fff; }')).toHaveLength(1);
      expect(findRawValuesInCss('.a { color: #A1B2C3; }')).toHaveLength(1);
    });

    it('色彩函式', () => {
      expect(findRawValuesInCss('.a { color: rgb(0 0 0); background: oklch(0.5 0 0); border-color: hsl(0 0% 0%); }')).toHaveLength(3);
    });

    it('px 數值', () => {
      expect(findRawValuesInCss('.a { height: 44px; }')).toHaveLength(1);
      expect(findRawValuesInCss('.a { margin: 0 12.5px; }')).toHaveLength(1);
    });

    it('@apply 裡的 Tailwind 任意值', () => {
      expect(findRawValuesInCss('.a { @apply h-[44px] bg-[#fff]; }').length).toBeGreaterThanOrEqual(1);
      expect(findRawValuesInCss('.a { @apply w-[var(--x)]; }')).toHaveLength(0);
    });
  });

  describe('不該抓的放過', () => {
    it('引用代號', () => {
      expect(findRawValuesInCss('.a { height: var(--row-height); color: var(--foreground); @apply h-(--row-height) bg-card; }')).toEqual([]);
    });

    it('0 與百分比與無單位數字', () => {
      expect(findRawValuesInCss('.a { margin: 0; width: 100%; line-height: 1.5; z-index: 10; opacity: .5; }')).toEqual([]);
    });
  });
});
