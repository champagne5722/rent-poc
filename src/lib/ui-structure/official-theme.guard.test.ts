import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE, isTokenRule, parseCssRules, tokenValues } from './reui-theme';

// 官方外框的頁（data-official，#1222）的值等於 shadcn/ui 官方範例的值。
// 依據：使用者 2026-12-22「既然選了框架就直接用」、2026-12-23「看起來後台和你的範例不一樣」。畫面上的 px 由 e2e/flows/design-system-reui.e2e.ts 的 OFFICIAL 量測，這裡守主題檔。

const OFFICIAL_FILE = 'src/components/reui/theme-official.css';
const STYLE_FILE = 'src/components/reui/style-official.css';
const OFFICIAL_ROOT = ':root:has([data-official])';
const themeCss = readRepoFile(OFFICIAL_FILE);
// 字型宣告（@font-face）沒有選擇器，另外驗
const FONT_FACE = /@font-face \{[^}]*\}/g;
const rules = parseCssRules(themeCss.replace(FONT_FACE, ''));
const own = tokenValues(rules);

describe('官方外框的頁：主題值照官方預設', () => {
  it('只套在帶 data-official 的頁', () => {
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules) for (const selector of rule.selector.split(',')) expect(selector.trim().startsWith(OFFICIAL_ROOT), selector).toBe(true);
  });

  it('根字級是瀏覽器預設（16px），英數字用 Geist，html 與 body 都套', () => {
    const root = rules.find((r) => !isTokenRule(r));
    expect(root?.selector.split(',').map((s) => s.trim())).toEqual([OFFICIAL_ROOT, `${OFFICIAL_ROOT} body`]);
    expect(root?.declarations).toEqual([
      { name: 'font-size', value: 'var(--official-root-size)' },
      { name: 'line-height', value: 'var(--ui-line-height)' },
      { name: 'font-family', value: "'Geist', var(--font-family)" },
    ]);
    expect(own['--official-root-size']).toBe('100%');
  });

  it('字級、字重、間距、圓角是 Tailwind 與官方的 rem 原值；頁首 49px、預設按鈕 36px', () => {
    expect(own).toMatchObject({
      '--spacing': '0.25rem',
      '--radius': '0.625rem',
      '--radius-md': 'calc(var(--radius) * 0.8)',
      '--text-xs': '0.75rem',
      '--text-sm': '0.875rem',
      '--text-base': '1rem',
      '--text-xl': '1.25rem',
      '--text-2xl': '1.5rem',
      '--font-weight-medium': '500',
      '--shell-header-height': '3.0625rem',
      '--control-height': '2.25rem',
    });
  });

  it('彈出層的字級規則不套在官方外框的頁：卡片內容（card-content）要繼承卡片的 text-sm', () => {
    const popup = parseCssRules(readRepoFile('src/components/reui/reui.css')).filter((r) => r.selector.includes("[data-slot$='-content']") && r.declarations.some((d) => d.name === 'font-size'));
    expect(popup.length).toBe(1);
    expect(popup[0].selector).toContain(':root:not(:has([data-official]))');
  });

  it('不改主色與狀態色：靛藍與狀態色沿用原本的主題檔', () => {
    expect(Object.keys(own).filter((name) => /^--(brand|primary|ring|state-|tone-|success|warning|destructive)/.test(name))).toEqual([]);
  });

  it('在 theme-reui.css 之後載入，才蓋得過它的值', () => {
    const css = readRepoFile('src/components/reui/reui.css');
    expect(css.indexOf("@import './theme-official.css'")).toBeGreaterThan(css.indexOf("@import './theme-reui.css'"));
  });
});

describe('官方外框的頁：字型', () => {
  it('Geist 只涵蓋英數字，字型檔與授權全文都在 repo', () => {
    const faces = themeCss.match(FONT_FACE) ?? [];
    expect(faces).toHaveLength(1);
    // 中文（U+4E00 起）不在範圍，照舊用系統字型
    expect(faces[0]).toContain('unicode-range: U+0000-00FF, U+2010-2015, U+2212;');
    expect(faces[0]).toContain("url('./fonts/Geist-Variable.woff2')");
    expect(readRepoFile('src/components/reui/fonts/Geist-LICENSE.txt')).toContain('SIL Open Font License, Version 1.1');
  });
});

describe('官方外框的頁：元件樣式（style-official.css）', () => {
  const style = readRepoFile(STYLE_FILE).replace(/\/\*[\s\S]*?\*\//g, '');

  it('整份包在 :where(:root:has([data-official]))，其他頁不受影響', () => {
    expect(style.trim().startsWith(':where(:root:has([data-official])) {')).toBe(true);
    let depth = 0;
    const closes = [...style.trim()].flatMap((c, i) => ((depth += c === '{' ? 1 : c === '}' ? -1 : 0), c === '}' && depth === 0 ? [i] : []));
    expect(closes).toEqual([style.trim().length - 1]);
  });

  it('在 nova 與兩個主題檔之後載入，才蓋得過它們的尺寸', () => {
    const css = readRepoFile('src/components/reui/reui.css');
    const at = (file: string) => css.indexOf(`@import './${file}'`);
    for (const file of ['reui-style-nova.css', 'theme-linear.css', 'theme-reui.css']) expect(at('style-official.css'), file).toBeGreaterThan(at(file));
  });

  it('主要按鈕滑鼠停留時的底色，白字對比至少 4.5:1', () => {
    expect(style).toMatch(/\.cn-button-variant-default \{\s*@apply hover:bg-\(--brand-hover\);/);
    const hex = /--brand-hover: #([0-9a-f]{6});/i.exec(readRepoFile('src/components/reui/theme-linear.css'))?.[1] ?? '';
    const [r, g, b] = [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    expect(1.05 / (0.2126 * r + 0.7152 * g + 0.0722 * b + 0.05)).toBeGreaterThanOrEqual(4.5);
  });
});

describe('ReUI 主題的統一尺寸不套在官方外框的頁', () => {
  // 改尺寸、字級或字重的元件規則，選擇器必須排除 data-official；只有展示站自己的元件（官方範例沒有）可以不排除
  const SIZE = /^(height|width|min-height|padding.*|font-size|font-weight|line-height|align-self|grid-row)$/;
  const OWN_PARTS = /\[data-slot='(breadcrumb-link|field-label|setting-link|item|item-group|filter-bar)'\]|\[data-type='|data-density\]|header:has\(> \[data-slot='sidebar-trigger'\]\)/;
  const sized = parseCssRules(readRepoFile(REUI_THEME_FILE)).filter((r) => !isTokenRule(r) && r.declarations.some((d) => SIZE.test(d.name)));

  it('官方範例用到的元件，尺寸規則都排除 data-official', () => {
    expect(sized.length).toBeGreaterThan(10);
    const leaks = sized.flatMap((r) => r.selector.split(/,\s*\n/)).map((s) => s.trim()).filter((s) => !s.includes(':where(:not(:has([data-official])))') && !OWN_PARTS.test(s));
    expect(leaks, '這些規則會蓋掉官方元件的尺寸。改法：選擇器開頭寫 :root:has([data-theme=\'reui\']):where(:not(:has([data-official])))').toEqual([]);
  });
});
