// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { BRAND_ON_SURFACE_MIN, TEXT_ON_BRAND_MIN, brandOverrideCss, brandPasses, checkBrand, contrastRatio, deriveBrand, failureLines, formatRatio, isHex, mix, parseHex, type Hex } from './brand';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars, parseThemeVars, themeColor } from './theme-source';

// 品牌色的純函式（#1132）：色碼格式、對比、滑過色、淡底與邊線的規則、存檔前的檢查、覆寫用的 CSS。
// 底色與預設值讀真的主題檔（theme-linear.css），不在測試裡另寫一份。

const vars = loadThemeVars();
const surfaces = brandSurfacesOf(vars);
const DEFAULT = defaultBrandOf(vars);

describe('色碼只收 #rrggbb', () => {
  it('整理：去空白、轉小寫', () => {
    expect(parseHex('  #5E6AD2 ')).toBe('#5e6ad2');
    expect(parseHex('#000000')).toBe('#000000');
  });

  it.each([
    ['三碼縮寫', '#fff'],
    ['沒有井號', '5e6ad2'],
    ['八碼（含透明度）', '#5e6ad2ff'],
    ['色名', 'red'],
    ['rgb()', 'rgb(1,2,3)'],
    ['不是十六進位', '#gggggg'],
    ['後面接 CSS', '#5e6ad2;}body{display:none'],
    ['後面接結束標籤', '#5e6ad2</style><script>alert(1)</script>'],
    ['中間換行', '#5e6ad2\n}'],
    ['var()', 'var(--x)'],
    ['url()', 'url(https://example.com/x)'],
    ['空字串', ''],
  ])('拒絕：%s', (_name, input) => {
    expect(parseHex(input)).toBeNull();
    expect(isHex(input)).toBe(false);
  });

  it.each([null, undefined, 123, {}, ['#5e6ad2']])('不是字串一律拒絕：%j', (input) => {
    expect(parseHex(input)).toBeNull();
    expect(isHex(input)).toBe(false);
  });

  it('isHex 不整理：大寫不算（資料庫的 CHECK 也只收小寫）', () => {
    expect(isHex('#5E6AD2')).toBe(false);
  });
});

describe('對比（WCAG 2）', () => {
  it('黑白是 21，同色是 1，順序不影響', () => {
    expect(contrastRatio('#000000', '#ffffff')).toBeCloseTo(21, 5);
    expect(contrastRatio('#ffffff', '#000000')).toBeCloseTo(21, 5);
    expect(contrastRatio('#5e6ad2', '#5e6ad2')).toBe(1);
  });

  it('已知的值：白字在預設品牌色上 4.70，在 Linear 量到的 #6d78d5 上 3.96', () => {
    expect(contrastRatio('#ffffff', '#5e6ad2')).toBeCloseTo(4.7, 2);
    expect(contrastRatio('#ffffff', '#6d78d5')).toBeCloseTo(3.96, 2);
  });

  it('畫面上的寫法無條件捨去：差一點不到門檻時不會被寫成剛好到', () => {
    expect(formatRatio(4.4999)).toBe('4.49');
    expect(formatRatio(4.5)).toBe('4.50');
    expect(formatRatio(3)).toBe('3.00');
  });
});

describe('滑過色與淡底跟著品牌色', () => {
  it('規則：滑過色混進 14% 的黑，淡底混進 88.5% 的白，邊線混進 21% 的白', () => {
    const { brand, hover, subtle, border } = deriveBrand('#1f6f5c');
    expect(brand).toBe('#1f6f5c');
    expect([hover, subtle, border]).toEqual(['#1b5f4f', '#e5eeec', '#4e8d7e']);
  });

  it('混色：0 是原色，1 是另一色', () => {
    expect(mix('#1f6f5c', '#000000', 0)).toBe('#1f6f5c');
    expect(mix('#1f6f5c', '#ffffff', 1)).toBe('#ffffff');
  });

  it('結果一定是 #rrggbb', () => {
    for (const brand of ['#000000', '#ffffff', '#5e6ad2', '#ff0000', '#010203'] as Hex[]) {
      const { hover, subtle, border } = deriveBrand(brand);
      expect(isHex(hover) && isHex(subtle) && isHex(border)).toBe(true);
    }
  });

  it('滑過色比品牌色深，所以白字在滑過色上的對比不會比在品牌色上低', () => {
    for (const brand of ['#5e6ad2', '#1f6f5c', '#b4261f', '#7a7a7a', '#f5d90a'] as Hex[]) {
      expect(contrastRatio('#ffffff', deriveBrand(brand).hover)).toBeGreaterThanOrEqual(contrastRatio('#ffffff', brand));
    }
  });

  it('預設品牌色用這個規則得到的值和主題檔手調的值相近（每個色版差 20 以內）', () => {
    const near = (a: string, b: string) => [1, 3, 5].every((i) => Math.abs(parseInt(a.slice(i, i + 2), 16) - parseInt(b.slice(i, i + 2), 16)) <= 20);
    const { hover, subtle, border } = deriveBrand(DEFAULT);
    expect(near(hover, themeColor(vars, '--brand-hover'))).toBe(true);
    expect(near(subtle, themeColor(vars, '--brand-subtle'))).toBe(true);
    expect(near(border, themeColor(vars, '--brand-border'))).toBe(true);
  });
});

describe('存檔前的對比檢查', () => {
  it('門檻：品牌色上的文字 4.5，品牌色在底色上 3', () => {
    expect([TEXT_ON_BRAND_MIN, BRAND_ON_SURFACE_MIN]).toEqual([4.5, 3]);
  });

  it('主題檔的預設品牌色四項都合格', () => {
    const checks = checkBrand(DEFAULT, surfaces);
    expect(checks.map((c) => [c.id, c.min, c.pass])).toEqual([
      ['text-on-brand', 4.5, true],
      ['brand-on-window', 3, true],
      ['brand-on-workspace', 3, true],
      ['brand-on-raised', 3, true],
    ]);
    expect(brandPasses(checks)).toBe(true);
  });

  it('Linear 量到的 #6d78d5：白字 3.96，不合格', () => {
    const checks = checkBrand('#6d78d5', surfaces);
    expect(brandPasses(checks)).toBe(false);
    expect(failureLines(checks)).toEqual(['品牌色上的白色文字 3.96:1，至少要 4.5:1']);
  });

  it('太淡的顏色：四項都不合格，每一項都寫出實際的值與門檻', () => {
    const checks = checkBrand('#f5d90a', surfaces);
    expect(checks.every((c) => !c.pass)).toBe(true);
    expect(failureLines(checks)).toEqual([
      '品牌色上的白色文字 1.41:1，至少要 4.5:1',
      '視窗與側欄上的品牌色 1.23:1，至少要 3:1',
      '工作區卡片上的品牌色 1.34:1，至少要 3:1',
      '白底上的品牌色 1.41:1，至少要 3:1',
    ]);
  });

  it('黑色合格', () => {
    expect(brandPasses(checkBrand('#000000', surfaces))).toBe(true);
  });
});

describe('覆寫用的 CSS', () => {
  it('合法的色碼：範圍和主題檔相同（有 data-ds="linear" 的頁面），四個變數一起換', () => {
    expect(brandOverrideCss('#1f6f5c')).toBe("html:root:has([data-ds='linear']){--brand:#1f6f5c;--brand-hover:#1b5f4f;--brand-subtle:#e5eeec;--brand-border:#4e8d7e}");
  });

  it('輸出只有固定的樣板加四個 #rrggbb，沒有別的字元能進來', () => {
    expect(brandOverrideCss('#1f6f5c')).toMatch(/^html:root:has\(\[data-ds='linear'\]\)\{--brand:#[0-9a-f]{6};--brand-hover:#[0-9a-f]{6};--brand-subtle:#[0-9a-f]{6};--brand-border:#[0-9a-f]{6}\}$/);
  });

  it.each([null, undefined, '', '#FFF', '#5E6AD2', 'red', '#5e6ad2;}*{display:none}', '#5e6ad2</style><script>alert(1)</script>', 42, {}])('不是小寫 #rrggbb 時什麼都不輸出：%j', (value) => {
    expect(brandOverrideCss(value)).toBe('');
  });
});

describe('主題檔是值的來源', () => {
  const css = readFileSync(join(process.cwd(), 'src/components/reui/theme-linear.css'), 'utf8');

  it('讀得到品牌色、三層底色與品牌色上的文字色', () => {
    expect(DEFAULT).toBe(/--brand:\s*(#[0-9a-f]{6});/.exec(css)?.[1]);
    expect(surfaces).toEqual({
      onBrand: /--primary-foreground:\s*(#[0-9a-f]{6});/.exec(css)?.[1],
      window: /--sidebar:\s*(#[0-9a-f]{6});/.exec(css)?.[1],
      workspace: /--background:\s*(#[0-9a-f]{6});/.exec(css)?.[1],
      raised: /--card:\s*(#[0-9a-f]{6});/.exec(css)?.[1],
    });
  });

  it('var(--x) 換成它指到的值；註解裡的字不算', () => {
    const parsed = parseThemeVars(":root:has([data-ds='linear']) {\n  /* --fake: #000000; */\n  --brand: #112233;\n  --primary: var(--brand);\n  --ring: var(--primary);\n  --size: 28px;\n}\n\n:where(x) { .a { color: red; } }\n");
    expect(parsed).toEqual({ '--brand': '#112233', '--primary': '#112233', '--ring': '#112233', '--size': '28px' });
    expect(vars['--primary']).toBe(DEFAULT);
  });

  it('主題檔的值不是 #rrggbb，或指到沒有定義的變數時丟錯，不用猜的值', () => {
    expect(() => themeColor({ '--brand': 'oklch(0.5 0.1 250)' }, '--brand')).toThrow(/不是 #rrggbb/);
    expect(() => themeColor({}, '--brand')).toThrow(/不是 #rrggbb/);
    expect(() => parseThemeVars(":root:has([data-ds='linear']) {\n  --a: var(--missing);\n}\n")).toThrow(/沒有定義/);
    expect(() => parseThemeVars('body { color: red; }')).toThrow(/主題檔沒有/);
  });
});
