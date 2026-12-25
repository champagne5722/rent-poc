import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE, isTokenRule, parseCssRules, tokenValues } from './reui-theme';

// 官方外框的頁（data-official，#1222、ADR-0119）的值等於使用者選的官方設定 b27GcrRo。
// 依據：使用者 2026-12-23「都先用預設的就好 --preset b27GcrRo」。
// 比對的對象是官方工具用同一個設定產生的樣式檔。畫面上的 px 由 e2e/flows/design-system-reui.e2e.ts 的 OFFICIAL 量測。

const OFFICIAL_FILE = 'src/components/reui/theme-official.css';
const PRESET_FILE = 'src/components/reui/official/fixtures/preset-b27GcrRo.css';
const OFFICIAL_ROOT = ':root:has([data-official])';
const rules = parseCssRules(readRepoFile(OFFICIAL_FILE));
const own = tokenValues(rules);
const preset = tokenValues(parseCssRules(readRepoFile(PRESET_FILE)).filter((r) => r.selector === ':root'));

/** 和官方不同的值，有三個（ADR-0119 決議 4）。前兩個加深官方預設值（全站的代號），讓文字對比到 4.5:1。 */
const DARKER = { '--muted-foreground': 'oklch(0.53 0 0)', '--destructive': 'oklch(0.52 0.22 27.325)' };
/** 第三個是官方沒有的代號：沒有勾選與部分選取的核取方塊的邊框，只套在核取方塊，不動 --input（#1635）。 */
const CHECKBOX_BORDER = { '--checkbox-border': 'oklch(0.64 0 0)' };

/** 灰階 oklch(L 0 0) 的相對亮度是 L 的三次方；對比照 WCAG。 */
const contrast = (a: number, b: number) => (Math.max(a, b) ** 3 + 0.05) / (Math.min(a, b) ** 3 + 0.05);

describe('官方外框的頁：主題值照官方設定 b27GcrRo', () => {
  it('只套在帶 data-official 的頁', () => {
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules) for (const selector of rule.selector.split(/,(?![^()]*\))/)) expect(selector.trim().startsWith(OFFICIAL_ROOT), selector).toBe(true);
  });

  it('顏色與圓角等於官方工具產生的值，不同的只有登記的三個', () => {
    const names = Object.keys(preset).filter((name) => !name.startsWith('--chart-'));
    expect(names.length).toBeGreaterThan(25);
    expect(Object.fromEntries(names.map((name) => [name, own[name]]))).toEqual({ ...Object.fromEntries(names.map((name) => [name, preset[name]])), ...DARKER });
    // 官方沒有的顏色代號只有登記的那一個（--state-info-* 與 --official-* 等不是 oklch 值）
    const extra = Object.keys(own).filter((name) => /^oklch\(/.test(own[name]) && !(name in preset));
    expect(Object.fromEntries(extra.map((name) => [name, own[name]]))).toEqual(CHECKBOX_BORDER);
  });

  it('沒有勾選的核取方塊：邊框對白底與淺灰底至少 3:1，官方的值不到；--input 沒有動', () => {
    const lightness = (value: string) => Number(/^oklch\(([\d.]+) 0 0\)$/.exec(value)?.[1]);
    const border = lightness(own['--checkbox-border']);
    for (const surface of ['--background', '--card', '--muted', '--secondary', '--accent', '--sidebar']) {
      expect(contrast(border, lightness(own[surface])), surface).toBeGreaterThanOrEqual(3);
    }
    expect(contrast(lightness(preset['--input']), lightness(own['--background']))).toBeLessThan(3);
    expect(own['--input']).toBe(preset['--input']);
    // 選最淺的整齊數字：再淺 0.01 就不到 3:1
    expect(contrast(border + 0.01, lightness(own['--muted']))).toBeLessThan(3);
  });

  it('核取方塊的邊框規則只管沒有勾選與部分選取、沒有錯誤、沒有鍵盤焦點、沒有停用的方塊，且讀 --checkbox-border', () => {
    const rule = rules.find((r) => r.selector.includes("[data-slot='checkbox']"));
    expect(rule?.declarations).toEqual([{ name: 'border-color', value: 'var(--checkbox-border)' }]);
    const selector = rule?.selector ?? '';
    expect(selector.startsWith(OFFICIAL_ROOT)).toBe(true);
    for (const included of ["[data-state='unchecked']", "[data-state='indeterminate']", ":not([aria-invalid='true'])", ':not(:focus-visible)', ':not(:disabled)']) expect(selector, included).toContain(included);
  });

  it('次要文字在選取列的底色上至少 4.5:1；官方的值不到（所以才加深）', () => {
    const lightness = (value: string) => Number(/^oklch\(([\d.]+) 0 0\)$/.exec(value)?.[1]);
    expect(contrast(lightness(own['--muted-foreground']), lightness(own['--muted']))).toBeGreaterThanOrEqual(4.5);
    expect(contrast(lightness(preset['--muted-foreground']), lightness(preset['--muted']))).toBeLessThan(4.5);
  });

  it('元件直接讀的圓角變數，算法等於官方', () => {
    const css = readRepoFile(PRESET_FILE);
    for (const name of ['--radius-xl', '--radius-4xl']) expect(css).toContain(`${name}: ${own[name]};`);
  });

  it('字型是官方設定的 Inter，檔案附在專用目錄；根字級是瀏覽器預設（16px），html 與 body 都套', () => {
    expect(own['--official-font']).toMatch(/^'Inter Variable', /);
    expect(readRepoFile(OFFICIAL_FILE)).toContain("url('./official/fonts/inter-latin-wght-normal.woff2')");
    const root = rules.find((r) => !isTokenRule(r));
    expect(root?.selector.split(',').map((s) => s.trim())).toEqual([OFFICIAL_ROOT, `${OFFICIAL_ROOT} body`]);
    expect(root?.declarations).toEqual([
      { name: 'font-size', value: 'var(--official-root-size)' },
      { name: 'line-height', value: 'var(--ui-line-height)' },
      { name: 'font-family', value: 'var(--official-font)' },
    ]);
    expect(own['--official-root-size']).toBe('100%');
  });

  it('後台改過的 Tailwind 預設值都寫回來', () => {
    expect(own).toMatchObject({
      '--spacing': '0.25rem',
      '--text-xs': '0.75rem',
      '--text-sm': '0.875rem',
      '--text-base': '1rem',
      '--text-2xl': '1.5rem',
      '--font-weight-medium': '500',
    });
  });

  it('彈出層的字級規則不套在官方外框的頁：卡片內容（card-content）要繼承卡片的 text-sm', () => {
    const popup = parseCssRules(readRepoFile('src/components/reui/reui.css')).filter((r) => r.selector.includes("[data-slot$='-content']") && r.declarations.some((d) => d.name === 'font-size'));
    expect(popup.length).toBe(1);
    expect(popup[0].selector).toContain(':root:not(:has([data-official]))');
  });

  it('在 theme-reui.css 之後載入，才蓋得過它的值', () => {
    const css = readRepoFile('src/components/reui/reui.css');
    expect(css.indexOf("@import './theme-official.css'")).toBeGreaterThan(css.indexOf("@import './theme-reui.css'"));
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
