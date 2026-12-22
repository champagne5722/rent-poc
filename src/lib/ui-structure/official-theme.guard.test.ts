import { describe, expect, it } from 'vitest';
import { readRepoFile } from './source-scan';
import { REUI_THEME_FILE, isTokenRule, parseCssRules, tokenValues } from './reui-theme';

// 官方外框的頁（data-official，#1222）的值等於 shadcn/ui 官方 radix-nova 的預設。
// 依據：使用者 2026-12-22「既然選了框架就直接用」。畫面上的 px 由 e2e/flows/design-system-reui.e2e.ts 的 OFFICIAL 量測，這裡守主題檔。

const OFFICIAL_FILE = 'src/components/reui/theme-official.css';
const OFFICIAL_ROOT = ':root:has([data-official])';
const rules = parseCssRules(readRepoFile(OFFICIAL_FILE));
const own = tokenValues(rules);

describe('官方外框的頁：主題值照官方預設', () => {
  it('只套在帶 data-official 的頁', () => {
    expect(rules.length).toBeGreaterThan(1);
    for (const rule of rules) for (const selector of rule.selector.split(',')) expect(selector.trim().startsWith(OFFICIAL_ROOT), selector).toBe(true);
  });

  it('根字級是瀏覽器預設（16px），html 與 body 都套', () => {
    const root = rules.find((r) => !isTokenRule(r));
    expect(root?.selector.split(',').map((s) => s.trim())).toEqual([OFFICIAL_ROOT, `${OFFICIAL_ROOT} body`]);
    expect(root?.declarations).toEqual([
      { name: 'font-size', value: 'var(--official-root-size)' },
      { name: 'line-height', value: 'var(--ui-line-height)' },
    ]);
    expect(own['--official-root-size']).toBe('100%');
  });

  it('字級、字重、間距、圓角是 Tailwind 與 nova 的 rem 原值', () => {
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
