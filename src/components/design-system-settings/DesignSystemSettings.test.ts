// @vitest-environment node
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import SettingsTemplate from '@/components/reui/templates/SettingsTemplate';
import { PAGE_TYPES } from '@/components/reui/templates/page-types';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { brandDraft, designSystemView, type DesignSystemViewInput, type DesignSystemViewState } from '@/lib/design-system/view';
import DesignSystemSettings from './DesignSystemSettings';

// 設計系統設定頁：畫面上的值來自主題檔、品牌色能不能存的判斷、頁面檔只組合範本。

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: () => undefined, refresh: () => undefined }) }));

const vars = loadThemeVars();
const base: DesignSystemViewInput = { vars, defaultBrand: defaultBrandOf(vars), saved: null, surfaces: brandSurfacesOf(vars) };
const noop = () => undefined;
const handlers = { onInput: noop, onSave: noop, onReset: noop };
const stateOf = (input: DesignSystemViewInput, over: Partial<DesignSystemViewState> = {}): DesignSystemViewState => {
  const effective = input.saved ?? input.defaultBrand;
  return { input: effective, lastValid: effective, busy: false, ...over };
};
const view = (input = base, over: Partial<DesignSystemViewState> = {}) => designSystemView(input, stateOf(input, over), handlers);
const section = (v: ReturnType<typeof view>, id: string) => v.sections.find((s) => s.id === id)!;
const action = (v: ReturnType<typeof view>, id: string) => section(v, 'brand').actions!.find((a) => a.id === id)!;
const read = (path: string) => readFileSync(join(process.cwd(), path), 'utf8');

describe('畫面上的值來自主題檔', () => {
  it('顏色、字級、尺寸的每一列都是主題變數的值', () => {
    const v = view();
    expect(section(v, 'color').rows.map((r) => [r.id, r.value])).toEqual(
      ['--sidebar', '--background', '--card', '--border', '--input', '--foreground', '--muted-foreground', '--tertiary-foreground'].map((name) => [name, { kind: 'color', hex: vars[name] }]),
    );
    expect(section(v, 'type').rows.map((r) => (r.value.kind === 'type' ? r.value.text : ''))).toEqual([
      `${vars['--text-2xl']}／${vars['--text-2xl--line-height']}／600`,
      `${vars['--text-xl']}／${vars['--text-xl--line-height']}／600`,
      `${vars['--text-base']}／${vars['--text-base--line-height']}／600`,
      `${vars['--text-base']}／${vars['--text-base--line-height']}／400`,
      `${vars['--text-sm']}／${vars['--text-sm--line-height']}／500`,
      `${vars['--text-sm']}／${vars['--text-sm--line-height']}／400`,
      `${vars['--text-xs']}／${vars['--text-xs--line-height']}／500`,
    ]);
    const sizes = section(v, 'size').rows.filter((r) => r.value.kind === 'text');
    expect(sizes.map((r) => [r.id, r.value.kind === 'text' ? r.value.text : ''])).toEqual(
      ['--control-height', '--shell-header-height', '--row-height', '--radius-control', '--radius-surface', '--section-gap', '--content-padding-x'].map((name) => [name, vars[name]]),
    );
  });

  it('view.ts 與主元件不寫色碼與 px 數值（例句裡的預設色碼除外）', () => {
    for (const file of ['src/lib/design-system/view.ts', 'src/components/design-system-settings/DesignSystemSettings.tsx', 'src/app/settings/design-system/page.tsx']) {
      const source = read(file).replace(/\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
      expect(source.match(/#[0-9a-fA-F]{6}\b|\b\d+px\b/g) ?? [], file).toEqual([]);
    }
  });

  it('沒有覆寫時，滑過色與淡底顯示主題檔的原值；有覆寫或改了輸入時顯示跟著品牌色的值', () => {
    const untouched = section(view(), 'brand').rows;
    expect(untouched.find((r) => r.id === 'hover')!.value).toEqual({ kind: 'color', hex: vars['--brand-hover'] });
    expect(untouched.find((r) => r.id === 'subtle')!.value).toEqual({ kind: 'color', hex: vars['--brand-subtle'] });
    const typed = section(view(base, { input: '#1f6f5c', lastValid: '#1f6f5c' }), 'brand').rows;
    expect(typed.find((r) => r.id === 'hover')!.value).toEqual({ kind: 'color', hex: '#1b5f4f' });
    expect(typed.find((r) => r.id === 'subtle')!.value).toEqual({ kind: 'color', hex: '#e5eeec' });
  });

  it('頁面類型列出六種，名稱與用途取自 page-types.ts；已做好的範本檔真的存在', () => {
    expect(section(view(), 'page-types').rows.map((r) => [r.label, r.value])).toEqual(PAGE_TYPES.map((t) => [t.name, { kind: 'text', text: t.purpose }]));
    expect(PAGE_TYPES.length).toBe(6);
    for (const type of PAGE_TYPES) if (type.template) expect(() => read(`src/components/reui/templates/${type.template}`)).not.toThrow();
  });
});

describe('品牌色能不能存', () => {
  it('還沒改：儲存與還原都停用，沒有錯誤', () => {
    const v = view();
    expect(action(v, 'save').disabled).toBe(true);
    expect(action(v, 'reset').disabled).toBe(true);
    expect(section(v, 'brand').error).toBeUndefined();
  });

  it('改成合格的顏色：可以儲存，四項檢查都合格', () => {
    const v = view(base, { input: '#1F6F5C', lastValid: '#1f6f5c' });
    expect(action(v, 'save').disabled).toBe(false);
    expect(section(v, 'brand').error).toBeUndefined();
    const checks = section(v, 'brand').rows.filter((r) => r.value.kind === 'check');
    expect(checks.map((r) => (r.value.kind === 'check' ? [r.value.pass, r.value.status] : []))).toEqual([[true, '通過'], [true, '通過'], [true, '通過'], [true, '通過']]);
  });

  it('對比不合格：不能儲存，寫出每一項的實際對比與門檻', () => {
    const v = view(base, { input: '#6d78d5', lastValid: '#6d78d5' });
    expect(action(v, 'save').disabled).toBe(true);
    expect(section(v, 'brand').error).toEqual({ title: '對比不足，不能儲存', lines: ['品牌色上的白色文字 3.96:1，至少要 4.5:1'] });
    const first = section(v, 'brand').rows.find((r) => r.id === 'text-on-brand')!.value;
    expect(first).toEqual({ kind: 'check', pass: false, status: '未通過', text: '3.96:1，至少要 4.5:1' });
  });

  it('色碼格式不對：不能儲存，選色器停在上一個合法的值', () => {
    const v = view(base, { input: '#12', lastValid: base.defaultBrand });
    expect(action(v, 'save').disabled).toBe(true);
    expect(section(v, 'brand').error).toEqual({ title: '色碼必須是 # 加六位十六進位，例如 #5e6ad2', lines: [] });
    const input = section(v, 'brand').rows[0].value;
    expect(input).toMatchObject({ kind: 'colorInput', value: '#12', swatch: base.defaultBrand, invalid: true });
    expect(brandDraft(base, '#12')).toMatchObject({ brand: null, valid: false, dirty: false });
  });

  it('已經有覆寫：可以還原；輸入和已存的值相同時不能再存', () => {
    const saved = { ...base, saved: '#1f6f5c' as const };
    const v = view(saved);
    expect(action(v, 'reset').disabled).toBe(false);
    expect(action(v, 'save').disabled).toBe(true);
    expect(action(view(saved, { input: base.defaultBrand }), 'save').disabled).toBe(false);
  });

  it('送出中兩個動作都停用；伺服器拒絕時寫出原因；完成後有回饋', () => {
    const saved = { ...base, saved: '#1f6f5c' as const };
    const busy = view(saved, { input: '#b4261f', lastValid: '#b4261f', busy: true });
    expect([action(busy, 'save').disabled, action(busy, 'reset').disabled]).toEqual([true, true]);
    expect(section(view(base, { input: '#1f6f5c', lastValid: '#1f6f5c', serverError: '只有平台營運者能調整設計系統' }), 'brand').error).toEqual({ title: '只有平台營運者能調整設計系統', lines: [] });
    expect(section(view(saved, { notice: 'saved' }), 'brand').notice).toBe('已儲存');
    expect(section(view(base, { notice: 'reset' }), 'brand').notice).toBe('已還原成預設');
  });
});

describe('設定範本的結構', () => {
  const html = renderToStaticMarkup(createElement(DesignSystemSettings, base));

  it('用設計系統 v2 的外框，一個大標題，五個區段各一張卡片', () => {
    expect(html).toContain('data-ds="linear"');
    expect(html.match(/<h1[ >]/g)?.length).toBe(1);
    expect([...html.matchAll(/<h2[^>]*>([^<]+)<\/h2>/g)].map((m) => m[1])).toEqual(['品牌色', '顏色', '字級', '尺寸與元件', '頁面類型']);
    expect(html.match(/data-slot="frame"/g)?.length).toBe(5);
  });

  it('整頁只有一顆主要按鈕（儲存）；元件的樣本是真的 Button 與 Badge', () => {
    const buttons = [...html.matchAll(/<button[^>]*data-variant="([a-z]+)"[^>]*>([^<]*)</g)].map((m) => [m[1], m[2]]);
    expect(buttons.filter(([variant, label]) => variant === 'default' && label === '儲存').length).toBe(1);
    // 另一顆 default 外觀的是樣本裡的「主要」
    expect(buttons.filter(([variant]) => variant === 'default').map(([, label]) => label)).toEqual(['儲存', '主要']);
    expect(buttons.map(([, label]) => label)).toEqual(['儲存', '還原成預設', '主要', '次要', '文字', '危險', '小', '預設', '大']);
    expect(html.match(/data-slot="badge"/g)?.length).toBeGreaterThanOrEqual(8);
  });

  it('色碼輸入框與選色器都有給報讀器的名稱；回饋的容器是 role="status"', () => {
    expect(html).toMatch(/<input[^>]*type="color"[^>]*aria-label="選擇品牌色"/);
    expect(html).toMatch(/<input[^>]*type="text"[^>]*aria-label="品牌色的色碼"/);
    expect(html).toContain('role="status"');
  });

  it('對比不合格時畫面上有 role="alert" 的說明', () => {
    const bad = renderToStaticMarkup(createElement(SettingsTemplate, view(base, { input: '#6d78d5', lastValid: '#6d78d5' })));
    expect(bad).toMatch(/role="alert"[\s\S]*對比不足，不能儲存[\s\S]*品牌色上的白色文字 3\.96:1，至少要 4\.5:1/);
  });

  it('頁面檔與主元件只組合範本：沒有 className、style 與原生元素', () => {
    for (const file of ['src/app/settings/design-system/page.tsx', 'src/components/design-system-settings/DesignSystemSettings.tsx']) {
      const source = read(file).replace(/\/\/.*$/gm, '');
      expect(source, file).not.toMatch(/className|style=|<(div|span|h1|h2|button|input|p|section)[ >]/);
    }
  });

  it('範本不寫死內容欄與區段的尺寸，讀主題變數', () => {
    const theme = read('src/components/reui/theme-linear.css');
    const source = read('src/components/reui/templates/SettingsTemplate.tsx').replace(/\/\/.*$/gm, '');
    for (const hardcoded of ['max-w-240', 'px-8', 'pt-12', 'pb-8', 'min-h-7', 'mt-8']) expect(source, `寫死了 ${hardcoded}`).not.toMatch(new RegExp(`(?<![\\w-])${hardcoded}(?![\\w-])`));
    for (const variable of source.match(/\(--[a-z-]+\)/g) ?? []) {
      const name = variable.slice(1, -1);
      if (/^--(content|section|control|shell|radius)-/.test(name)) expect(theme, `用了主題沒有定義的 ${name}`).toContain(`${name}:`);
    }
  });
});
