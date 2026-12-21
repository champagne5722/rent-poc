import { describe, expect, it } from 'vitest';
import { STATUS_TONES, TONE_STATE } from '@/lib/status-presentation';
import { readRepoFile } from './source-scan';
import { THEME_FILE, parseThemeVars, resolveThemeVar } from './theme-file';
import { REUI_THEME_FILE, findComponentRuleViolations, isTokenRule, parseCssRules, tokenValues } from './reui-theme';

// ReUI 主題的語意代號（#1132）：
// 1. 元件規則（Alert、確認視窗、Badge、卡片、表格、按鈕）只引用代號，不寫原始值，也不引用沒定義的代號。
// 2. 五組代號都有定義。
// 3. 狀態的文字色對底色至少 4.5:1；文字三級對底色至少 4.5:1。
// 4. 狀態標籤的色調對到哪一種狀態色，主題檔與狀態呈現表（src/lib/status-presentation.ts 的 TONE_STATE）一致。

const reuiRules = parseCssRules(readRepoFile(REUI_THEME_FILE));
const linearVars = parseThemeVars(readRepoFile(THEME_FILE));
const own = tokenValues(reuiRules);
const rootBlock = Object.fromEntries(reuiRules[0].declarations.map((d) => [d.name, d.value]));
const all: Record<string, string> = { ...linearVars, ...rootBlock };
const hex = (name: string): string => resolveThemeVar(all[name] ?? name, all).toLowerCase();
const extra = new Set(Object.keys(linearVars));

const channel = (h: string, i: number) => parseInt(h.slice(1 + i * 2, 3 + i * 2), 16);
const luminance = (h: string) => {
  const [r, g, b] = [0, 1, 2].map((i) => channel(h, i) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};

const STATES = ['success', 'warning', 'danger', 'info'] as const;

describe('ReUI 主題：元件規則只引用代號', () => {
  it('讀得到規則（自我檢查）', () => {
    expect(reuiRules.filter(isTokenRule).length).toBeGreaterThan(3);
    expect(reuiRules.filter((r) => !isTokenRule(r)).length).toBeGreaterThan(10);
  });

  it('主題檔的元件規則沒有原始值，也沒有用到沒定義的代號', () => {
    expect(findComponentRuleViolations(reuiRules, extra), 'ReUI 主題的元件規則有原始值或未定義的代號。改法：把值放進代號規則，元件規則用 var(--代號)。').toEqual([]);
  });

  it('Alert、確認視窗、Badge、卡片、表格、按鈕都有規則讀代號', () => {
    const selectors = reuiRules.filter((r) => !isTokenRule(r)).map((r) => r.selector).join('\n');
    for (const slot of ['alert', 'alert-dialog-content', 'alert-dialog-media', 'badge', 'card', 'table-head']) expect(selectors, slot).toContain(`[data-slot='${slot}']`);
    for (const cls of ['.cn-button-size-default', '.cn-button-size-lg']) expect(selectors, cls).toContain(cls);
  });

  describe('故意寫錯時失敗', () => {
    const check = (css: string) => findComponentRuleViolations(parseCssRules(css), extra);
    it('色碼、色彩函式、px', () => {
      expect(check(`[data-slot='alert'] { color: #fff; }`)).toHaveLength(1);
      expect(check(`[data-slot='alert'] { background-color: oklch(0.5 0 0); }`)).toHaveLength(1);
      expect(check(`[data-slot='badge'] { height: 20px; }`)).toHaveLength(1);
    });
    it('沒定義的代號', () => {
      expect(check(`[data-slot='alert'] { color: var(--state-nope-fg); }`)).toEqual([expect.stringContaining('--state-nope-fg')]);
    });
    it('代號規則可以寫原始值，元件規則引用它通過', () => {
      expect(check(`:root { --state-x-fg: #123456; } [data-slot='alert'] { color: var(--state-x-fg); }`)).toEqual([]);
    });
  });
});

describe('ReUI 主題：五組代號都有定義', () => {
  const groups: Record<string, string[]> = {
    層次: ['--layer-page', '--layer-card', '--layer-aside', '--layer-border'],
    文字: ['--type-title-size', '--type-body-size', '--type-hint-size', '--ink-title', '--ink-body', '--ink-hint'],
    狀態: STATES.flatMap((s) => [`--state-${s}-fg`, `--state-${s}-bg`, `--state-${s}-border`]),
    密度: ['--density-head-height', '--density-row-height', '--density-control-height', '--density-cell-padding-x', '--density-gap'],
  };
  for (const [group, names] of Object.entries(groups)) {
    it(group, () => {
      expect(names.filter((n) => !(n in own))).toEqual([]);
    });
  }

  it('緊密密度和寬鬆密度的代號名稱相同', () => {
    const compact = reuiRules.find((r) => r.selector.includes("[data-density='compact']") && isTokenRule(r));
    expect(compact?.declarations.map((d) => d.name).sort()).toEqual(['--density-cell-padding-x', '--density-control-height', '--density-gap', '--density-head-height', '--density-row-height']);
  });
});

describe('ReUI 主題：字級、字重與控制項尺寸', () => {
  it('最小字級 13px，字重只有 400 與 600', () => {
    expect(parseFloat(all['--text-xs'])).toBeGreaterThanOrEqual(13);
    expect(parseFloat(hex('--type-hint-size'))).toBeGreaterThanOrEqual(13);
    for (const name of ['--type-page-weight', '--type-title-weight', '--type-body-weight', '--type-hint-weight', '--weight-strong', '--weight-regular']) expect(['400', '600'], name).toContain(all[name]);
    const declared = reuiRules.flatMap((r) => r.declarations).filter((d) => d.name === 'font-weight');
    expect(declared.filter((d) => !/^var\(--(weight-(strong|regular)|type-(page|title|body|hint)-weight)\)$/.test(d.value))).toEqual([]);
  });

  it('Tailwind 的 font-medium 在這個主題解析成一般字重：沒列舉的元件也不會是 500', () => {
    expect(hex('--font-weight-medium')).toBe('400');
    expect(hex('--font-weight-medium')).toBe(hex('--weight-regular'));
  });

  it('標題三級：頁面標題 20px／600、區塊與群組標題 16px／600、內文 14px／400', () => {
    expect([hex('--type-page-size'), all['--type-page-weight']]).toEqual(['20px', '600']);
    expect([hex('--type-title-size'), all['--type-title-weight']]).toEqual(['16px', '600']);
    expect([hex('--type-body-size'), all['--type-body-weight']]).toEqual(['14px', '400']);
  });

  it('加粗名單有 empty-title 與頁面標題，並用代號', () => {
    const strong = reuiRules.filter((r) => !isTokenRule(r) && r.declarations.some((d) => d.name === 'font-weight' && d.value === 'var(--weight-strong)'));
    const selectors = strong.map((r) => r.selector).join('\n');
    expect(selectors).toContain("[data-slot='empty-title']");
    const page = reuiRules.find((r) => r.selector.includes("[data-type='page-title']") && !isTokenRule(r));
    expect(page?.declarations.map((d) => `${d.name}: ${d.value}`)).toEqual(expect.arrayContaining(['font-size: var(--type-page-size)', 'font-weight: var(--type-page-weight)']));
  });

  it('列與卡片內縮的代號：列左右 12px、上下 8px，列表左右留白扣掉列的內縮，表格第一格補 16px', () => {
    expect([own['--item-padding-x'], own['--item-padding-y'], own['--card-inset-x'], own['--hairline']]).toEqual(['12px', '8px', '16px', '1px']);
    expect(own['--list-padding-x']).toContain('--item-padding-x');
    expect(linearVars['--list-padding-x']).toBe('var(--content-padding-x)');
    expect(linearVars['--font-weight-medium']).toBe('500');
    expect(readRepoFile('src/components/reui/patterns/RowGroup.tsx')).toContain('px-(--list-padding-x)');
    const selectors = reuiRules.filter((r) => !isTokenRule(r)).map((r) => r.selector).join('\n');
    for (const needle of ["[data-type='body-strong']", "[data-slot='table']", "[data-slot='card-header']:has([data-slot='card-action'])", "[data-slot='item-group']", "[data-slot='table-cell']:first-child", '.cn-button-size-icon', "[data-slot='field-label']", "[data-slot='tabs-trigger']:not([data-state='active'])", "[data-current='true']"]) expect(selectors, needle).toContain(needle);
  });

  it('頁首右緣與左緣同距：代號 12px，頁首用它', () => {
    expect(own['--header-edge-x']).toBe('12px');
    expect(linearVars['--header-edge-x']).toBe('10px');
    expect(readRepoFile('src/components/reui/templates/PageFrame.tsx')).toContain('pr-(--header-edge-x)');
  });

  it('按鈕與輸入框 36px，頁首最重要的按鈕 40px，頁首列容得下 40px 的按鈕', () => {
    expect(all['--control-height']).toBe('36px');
    expect(all['--control-height-lg']).toBe('40px');
    expect(parseFloat(all['--shell-header-height'])).toBeGreaterThanOrEqual(40 + 2 * 8);
  });

  it('表頭 40px，資料列寬鬆 44px、緊密 36px；新增的間距是 4 的倍數', () => {
    expect(all['--density-head-height']).toBe('40px');
    expect(all['--density-row-height']).toBe('44px');
    const compact = reuiRules.find((r) => r.selector.includes("[data-density='compact']") && isTokenRule(r))!;
    expect(Object.fromEntries(compact.declarations.map((d) => [d.name, d.value]))['--density-row-height']).toBe('36px');
    for (const name of ['--density-cell-padding-x', '--density-gap']) expect(parseFloat(all[name]) % 4, name).toBe(0);
  });
});

describe('ReUI 主題：對比', () => {
  for (const state of STATES) {
    it(`狀態 ${state}：文字色對底色至少 4.5:1，內文色對底色至少 4.5:1`, () => {
      const bg = hex(`--state-${state}-bg`);
      expect(contrast(hex(`--state-${state}-fg`), bg), '文字色對底色').toBeGreaterThanOrEqual(4.5);
      expect(contrast(hex('--ink-body'), bg), '內文色對底色').toBeGreaterThanOrEqual(4.5);
    });
  }

  it('文字三級對卡片與頁面底至少 4.5:1', () => {
    for (const ink of ['--ink-title', '--ink-body', '--ink-hint']) {
      for (const layer of ['--layer-card', '--layer-page']) expect(contrast(hex(ink), hex(layer)), `${ink} 在 ${layer}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it('編號與日期的第三級文字對卡片與頁面底至少 4.5:1', () => {
    for (const layer of ['--layer-card', '--layer-page']) expect(contrast(hex('--tertiary-foreground'), hex(layer)), layer).toBeGreaterThanOrEqual(4.5);
  });

  it('文字主色 #1d1d1f，次要 #59595b，輔助 #69696c，卡片 #ffffff，頁面底 #f9f9fa', () => {
    expect(hex('--ink-title')).toBe('#1d1d1f');
    expect(hex('--ink-body')).toBe('#1d1d1f');
    expect(hex('--foreground')).toBe('#1d1d1f');
    expect(hex('--ink-hint')).toBe('#59595b');
    expect(hex('--tertiary-foreground')).toBe('#69696c');
    expect(hex('--layer-card')).toBe('#ffffff');
    expect(hex('--layer-page')).toBe('#f9f9fa');
  });

  it('判斷：對比算得對', () => {
    expect(contrast('#000000', '#ffffff')).toBeCloseTo(21, 0);
    expect(contrast('#777777', '#ffffff')).toBeLessThan(4.5);
  });
});

describe('ReUI 主題：業務狀態對到狀態色（對照表只有一份）', () => {
  const rule = (tone: string) => reuiRules.find((r) => isTokenRule(r) && r.selector.includes(`[data-tone='${tone}']`));

  for (const tone of STATUS_TONES) {
    const state = TONE_STATE[tone];
    if (!state) {
      it(`${tone}：中性不接任何狀態色`, () => {
        expect(rule(tone)).toBeUndefined();
      });
      continue;
    }
    it(`${tone} 對到 ${state}`, () => {
      const found = rule(tone);
      expect(found, `主題檔沒有 [data-tone='${tone}'] 的色組規則`).toBeDefined();
      expect(Object.fromEntries(found!.declarations.map((d) => [d.name, d.value]))).toEqual({
        '--tone-fg': `var(--state-${state}-fg)`,
        '--tone-bg': `var(--state-${state}-bg)`,
        '--tone-border': `var(--state-${state}-border)`,
      });
    });
  }
});
