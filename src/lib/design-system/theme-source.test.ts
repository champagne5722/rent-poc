import { describe, expect, it } from 'vitest';
import { parseThemeVars, parseReuiOverrides } from './theme-source';

const LINEAR = ":root:has([data-ds='linear']) {\n  --brand: #5e6ad2;\n  --radius: 8px;\n  --control-height: 28px;\n  --ref: var(--radius);\n}\n:where(x) { }";
const REUI = ":root:has([data-theme='reui']) {\n  --radius: 10px;\n  --control-height: 32px;\n}\n";

describe('ReUI 預設尺寸的覆寫', () => {
  it('讀出覆寫區塊的變數', () => {
    expect(parseReuiOverrides(REUI)).toEqual({ '--radius': '10px', '--control-height': '32px' });
  });

  it('疊在 linear 的值上：顏色不變，尺寸換成 ReUI 的，var() 指到覆寫後的值', () => {
    const vars = parseThemeVars(LINEAR, REUI);
    expect(vars['--brand']).toBe('#5e6ad2');
    expect(vars['--control-height']).toBe('32px');
    expect(vars['--ref']).toBe('10px');
  });

  it('沒有傳覆寫時和原本一樣', () => {
    expect(parseThemeVars(LINEAR)['--control-height']).toBe('28px');
  });
});
