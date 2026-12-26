import { describe, expect, it } from 'vitest';
import { loadThemeVars, parseThemeVars } from './theme-source';

const LINEAR = ":root:has([data-ds='linear']) {\n  --brand: #5e6ad2;\n  --radius: 8px;\n  --ref: var(--radius);\n}\n:where(x) { }";

describe('主題檔的變數', () => {
  it('取第一個區塊的值，指到別的變數時換成它的值', () => {
    expect(parseThemeVars(LINEAR)).toEqual({ '--brand': '#5e6ad2', '--radius': '8px', '--ref': '8px' });
  });

  it('讀得到真的主題檔', () => {
    expect(loadThemeVars()['--brand']).toMatch(/^#[0-9a-f]{6}$/i);
  });
});
