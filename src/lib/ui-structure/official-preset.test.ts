import { describe, expect, it } from 'vitest';
import { GAMUT_MARGIN, MIN_CONTRAST, contrastRatio, deriveOfficialTheme, presetTokens } from '../../../scripts/ui/official-preset.mjs';

// 換官方外觀的指令（#1372）：主題值由官方工具產生的樣式檔轉出，專案加深的兩個顏色照新的值重算對比。
// 期望值的來源：ADR-0119 決議 4 與 theme-official.css 的註解（官方的值 4.34:1 與 4.05:1，加深後的值 0.53 與 0.52 0.22）。
// 樣式檔是官方工具給 b27GcrRo 的輸出節錄（寫死在這裡：repo 的 fixtures/preset.css 會跟著換外觀改變）。

const B27 = `@theme inline {
    --color-muted: var(--muted);
}

:root {
    --background: oklch(1 0 0);
    --primary: oklch(0.205 0 0);
    --muted: oklch(0.97 0 0);
    --muted-foreground: oklch(0.556 0 0);
    --destructive: oklch(0.577 0.245 27.325);
    --chart-1: oklch(0.87 0 0);
    --radius: 0.625rem;
}

.dark {
    --muted-foreground: oklch(0.708 0 0);
}
`;

/** 把官方樣式檔 :root 的某些值換掉，模擬另一組官方設定。 */
const withRoot = (css: string, values: Record<string, string>) =>
  Object.entries(values).reduce((out, [name, value]) => out.replace(new RegExp(`(:root \\{[\\s\\S]*?\\n\\s*${name}: )[^;]+;`), `$1${value};`), css);

describe('官方樣式檔的值', () => {
  it('讀出 :root 的代號，不含 .dark 與 @theme 的值', () => {
    const tokens = presetTokens(B27);
    expect(tokens['--muted-foreground']).toBe('oklch(0.556 0 0)');
    expect(tokens['--radius']).toBe('0.625rem');
    expect(tokens['--color-muted']).toBeUndefined();
  });
});

describe('對比的算法', () => {
  it('黑對白是 21:1，同色是 1:1', () => {
    expect(contrastRatio('oklch(0 0 0)', 'oklch(1 0 0)')).toBeCloseTo(21, 1);
    expect(contrastRatio('oklch(0.5 0.1 30)', 'oklch(0.5 0.1 30)')).toBeCloseTo(1, 5);
  });
});

describe('加深的兩個顏色', () => {
  it('b27GcrRo：照 ADR-0119 決議 4 得到 0.53 與 0.52 0.22，官方的值量到 4.34:1 與 4.05:1', () => {
    const theme = deriveOfficialTheme(B27);
    expect(theme.tokens['--muted-foreground']).toBe('oklch(0.53 0 0)');
    expect(theme.tokens['--destructive']).toBe('oklch(0.52 0.22 27.325)');
    const byName = Object.fromEntries(theme.checks.map((c) => [c.name, c]));
    expect(byName['--muted-foreground'].officialRatio).toBeCloseTo(4.34, 2);
    // 瀏覽器把色域外的顏色做色域映射，這裡用裁切，所以紅字和瀏覽器量到的 4.05 差 0.1 以內
    expect(Math.abs(byName['--destructive'].officialRatio - 4.05)).toBeLessThan(0.1);
    for (const check of theme.checks) expect(check.ratio, check.name).toBeGreaterThanOrEqual(4.5);
    expect(theme.problems).toEqual([]);
  });

  it('其他值照官方，不收圖表色', () => {
    const theme = deriveOfficialTheme(B27);
    expect(theme.tokens['--primary']).toBe('oklch(0.205 0 0)');
    expect(theme.tokens['--chart-1']).toBeUndefined();
  });

  it('官方的值已經比加深的值深時，用官方的值，只保留色調', () => {
    const theme = deriveOfficialTheme(withRoot(B27, { '--muted-foreground': 'oklch(0.45 0.02 260)' }));
    expect(theme.tokens['--muted-foreground']).toBe('oklch(0.45 0.02 260)');
  });

  it('有色調的灰：只降明度，彩度與色相照官方', () => {
    const theme = deriveOfficialTheme(withRoot(B27, { '--muted-foreground': 'oklch(0.553 0.013 58.071)' }));
    expect(theme.tokens['--muted-foreground']).toBe('oklch(0.53 0.013 58.071)');
  });

  it('底色太深、加深後仍不到 4.5:1：寫出是哪一個顏色、量到的對比與門檻', () => {
    const theme = deriveOfficialTheme(withRoot(B27, { '--muted': 'oklch(0.75 0 0)' }));
    expect(theme.problems).toHaveLength(1);
    expect(theme.problems[0]).toMatch(/^--muted-foreground（oklch\(0\.53 0 0\)）在 --muted（oklch\(0\.75 0 0\)）上量到 \d\.\d\d:1，不到門檻 4\.60:1/);
  });

  // 色域外的顏色這裡用裁切換算，瀏覽器量到的值和這裡差約 0.06（b27GcrRo 的紅字：這裡 3.99，瀏覽器 4.05）。
  // 門檻留這個餘量：這裡判合格時，瀏覽器量到的也一定到 4.5:1
  it('量到 4.5 以上、但不到 4.5 加上換算誤差：判不合格，寫出量到的值與門檻', () => {
    const theme = deriveOfficialTheme(withRoot(B27, { '--muted': 'oklch(0.95 0 0)' }));
    const check = theme.checks.find((c) => c.name === '--muted-foreground');
    expect(check?.ratio).toBeGreaterThan(4.5);
    expect(check?.ratio).toBeLessThan(MIN_CONTRAST + GAMUT_MARGIN);
    expect(theme.problems).toHaveLength(1);
    expect(theme.problems[0]).toContain(`量到 ${check?.ratio.toFixed(2)}:1，不到門檻 ${(MIN_CONTRAST + GAMUT_MARGIN).toFixed(2)}:1`);
    expect(theme.problems[0]).toContain(`可用性基準 ${MIN_CONTRAST}:1 加上色域換算的誤差 ${GAMUT_MARGIN}`);
  });

  it('門檻的餘量至少涵蓋量到的換算誤差 0.06；定案的 b27GcrRo（4.84 與 5.01）仍合格', () => {
    expect(GAMUT_MARGIN).toBeGreaterThanOrEqual(0.06);
    const theme = deriveOfficialTheme(B27);
    expect(theme.checks.map((c) => Number(c.ratio.toFixed(2)))).toEqual([4.84, 5.01]);
    expect(theme.problems).toEqual([]);
  });
});
