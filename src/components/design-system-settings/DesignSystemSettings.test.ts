// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { brandDraft, designSystemView, type DesignSystemViewInput, type DesignSystemViewState } from '@/lib/design-system/view';
import DesignSystemSettings from './DesignSystemSettings';

// 設計系統設定頁（#1132）：畫面上的值來自主題檔、品牌色能不能存的判斷、用單欄版型的設定變體。
// 頁面只組合版型由 G5（rent/ds-page-composes-only）與 G6（route-registry.guard.test.ts）檢查，這裡不重複。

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
const save = (v: ReturnType<typeof view>) => v.action!;
const reset = (v: ReturnType<typeof view>) => section(v, 'brand').action!;

describe('畫面上的值來自主題檔', () => {
  it('顏色、字級、尺寸的每一列都是主題檔的值', () => {
    const v = view();
    expect(section(v, 'color').rows.map((r) => [r.id, r.value])).toEqual(
      ['--sidebar', '--background', '--card', '--border', '--input', '--foreground', '--muted-foreground', '--tertiary-foreground'].map((name) => [name, { kind: 'color', hex: vars[name] }]),
    );
    expect(section(v, 'type').rows.map((r) => (r.value?.kind === 'type' ? r.value.text : ''))).toEqual([
      '24px／32px／600',
      '20px／28px／600',
      '15px／24px／600',
      '15px／24px／400',
      '13px／20px／500',
      '13px／20px／400',
      '12px／16px／500',
    ]);
    expect(section(v, 'size').rows.map((r) => [r.id, r.value && 'text' in r.value ? r.value.text : ''])).toEqual([
      ['--control-height', '28px'],
      ['--shell-header-height', '44px'],
      ['--row-height', '44px'],
      ['--radius-control', '8px'],
      ['--radius-surface', '12px'],
      ['--section-gap', '32px'],
      ['--content-padding-x', '32px'],
    ]);
  });

  it('區段由上而下：品牌色、顏色、狀態色、字級、尺寸、版面寬度與間距', () => {
    expect(view().sections.map((s) => s.title)).toEqual(['品牌色', '顏色', '狀態色', '字級', '尺寸', '版面寬度與間距']);
  });

  it('狀態色與版面寬度也是主題檔的值', () => {
    const v = view();
    expect(section(v, 'status').rows.map((r) => r.id)).toEqual(['--success', '--warning', '--destructive', '--success-subtle', '--warning-subtle']);
    expect(section(v, 'status').rows.every((r) => r.value?.kind === 'color' && r.value.hex === vars[r.id])).toBe(true);
    expect(section(v, 'layout').rows.map((r) => [r.id, r.value && 'text' in r.value ? r.value.text : ''])).toEqual([
      ['--content-max-width', '960px'],
      ['--guided-content-max-width', '760px'],
      ['--aside-width', '320px'],
      ['--shell-sidebar-width', '244px'],
      ['--content-padding-top', '48px'],
      ['--field-gap', '24px'],
    ]);
  });

  it('間距、高度與圓角畫出實際的樣子（不是只有數字），尺寸照主題檔的值', () => {
    const shapes = section(view(), 'size').rows.map((r) => (r.value?.kind === 'measure' ? [r.id, r.value.shape, r.value.px] : [r.id]));
    expect(shapes).toEqual([
      ['--control-height', 'height', 28],
      ['--shell-header-height', 'height', 44],
      ['--row-height', 'height', 44],
      ['--radius-control', 'radius', 8],
      ['--radius-surface', 'radius', 12],
      ['--section-gap', 'width', 32],
      ['--content-padding-x', 'width', 32],
    ]);
    const layout = section(view(), 'layout').rows.filter((r) => r.value?.kind === 'measure').map((r) => r.id);
    expect(layout).toEqual(['--content-padding-top', '--field-gap']);
  });

  it('區段沒有出處行；頁首麵包屑回到設計系統總覽', () => {
    const v = view();
    for (const s of v.sections) expect(s).not.toHaveProperty('source');
    expect(v.title).toBe('設計變數');
    expect(v.crumb).toEqual({ label: '設計系統', href: '/settings/design-system' });
  });

  it('沒有覆寫時，滑過色、淡底與邊線顯示主題檔的原值；改了輸入時顯示跟著品牌色的值', () => {
    const untouched = section(view(), 'brand').rows;
    expect(untouched.find((r) => r.id === 'hover')!.value).toEqual({ kind: 'color', hex: vars['--brand-hover'] });
    expect(untouched.find((r) => r.id === 'subtle')!.value).toEqual({ kind: 'color', hex: vars['--brand-subtle'] });
    expect(untouched.find((r) => r.id === 'border')!.value).toEqual({ kind: 'color', hex: vars['--brand-border'] });
    const typed = section(view(base, { input: '#1f6f5c', lastValid: '#1f6f5c' }), 'brand').rows;
    expect(typed.find((r) => r.id === 'hover')!.value).toEqual({ kind: 'color', hex: '#1b5f4f' });
    expect(typed.find((r) => r.id === 'subtle')!.value).toEqual({ kind: 'color', hex: '#e5eeec' });
    expect(typed.find((r) => r.id === 'border')!.value).toEqual({ kind: 'color', hex: '#4e8d7e' });
  });
});

describe('品牌色能不能存', () => {
  it('還沒改：儲存與還原都停用，沒有錯誤', () => {
    const v = view();
    expect(save(v)).toMatchObject({ label: '儲存', disabled: true });
    expect(reset(v)).toMatchObject({ label: '還原成預設', disabled: true });
    expect(section(v, 'brand').error).toBeUndefined();
  });

  it('改成合格的顏色：可以儲存，四項檢查都合格', () => {
    const v = view(base, { input: '#1F6F5C', lastValid: '#1f6f5c' });
    expect(save(v).disabled).toBe(false);
    expect(section(v, 'brand').error).toBeUndefined();
    const checks = section(v, 'brand').rows.filter((r) => r.value?.kind === 'check');
    expect(checks.map((r) => (r.value?.kind === 'check' ? [r.value.pass, r.value.status] : []))).toEqual([
      [true, '通過'],
      [true, '通過'],
      [true, '通過'],
      [true, '通過'],
    ]);
  });

  it('對比不合格：不能儲存，寫出每一項的實際對比與門檻', () => {
    const v = view(base, { input: '#6d78d5', lastValid: '#6d78d5' });
    expect(save(v).disabled).toBe(true);
    expect(section(v, 'brand').error).toEqual({ title: '對比不足，不能儲存', lines: ['品牌色上的白色文字 3.96:1，至少要 4.5:1'] });
    expect(section(v, 'brand').rows.find((r) => r.id === 'text-on-brand')!.value).toEqual({ kind: 'check', pass: false, status: '未通過', text: '3.96:1，至少要 4.5:1' });
  });

  it('色碼格式不對：不能儲存，選色器停在上一個合法的值', () => {
    const v = view(base, { input: '#12', lastValid: base.defaultBrand });
    expect(save(v).disabled).toBe(true);
    expect(section(v, 'brand').error).toEqual({ title: '色碼必須是 # 加六位十六進位，例如 #5e6ad2', lines: [] });
    expect(section(v, 'brand').rows[0].value).toMatchObject({ kind: 'colorInput', value: '#12', swatch: base.defaultBrand, invalid: true });
    expect(brandDraft(base, '#12')).toMatchObject({ brand: null, valid: false, dirty: false });
  });

  it('已經有覆寫：可以還原；輸入和已存的值相同時不能再存', () => {
    const saved = { ...base, saved: '#1f6f5c' as const };
    expect(reset(view(saved)).disabled).toBe(false);
    expect(save(view(saved)).disabled).toBe(true);
    expect(save(view(saved, { input: base.defaultBrand })).disabled).toBe(false);
  });

  it('送出中兩個動作都停用；伺服器拒絕時寫出原因；完成後有回饋', () => {
    const saved = { ...base, saved: '#1f6f5c' as const };
    const busy = view(saved, { input: '#b4261f', lastValid: '#b4261f', busy: true });
    expect([save(busy).disabled, reset(busy).disabled]).toEqual([true, true]);
    expect(section(view(base, { input: '#1f6f5c', lastValid: '#1f6f5c', serverError: '只有平台營運者能調整設計系統' }), 'brand').error).toEqual({ title: '只有平台營運者能調整設計系統', lines: [] });
    expect(section(view(saved, { notice: 'saved' }), 'brand').notice).toBe('已儲存');
    expect(section(view(base, { notice: 'reset' }), 'brand').notice).toBe('已還原成預設');
    expect(section(view(), 'brand').notice).toBe('');
  });
});

describe('頁面', () => {
  it('用單欄版型的設定變體；儲存是頁首唯一的主要按鈕', () => {
    const html = renderToStaticMarkup(createElement(DesignSystemSettings, base));
    expect(html).toContain('data-template="single"');
    expect(html).toContain('data-variant="settings"');
    const header = html.slice(html.indexOf('<header'), html.indexOf('</header>'));
    expect(header).toContain('設計系統');
    expect(header).toMatch(/data-variant="default"[^>]*>儲存|>儲存</);
    expect(html.match(/data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g)).toHaveLength(1);
  });

  it('沒有權限：只顯示原因', () => {
    const html = renderToStaticMarkup(createElement(DesignSystemSettings, { kind: 'forbidden' }));
    expect(html).toContain('只有平台營運者身分能開啟設計系統');
    expect(html).not.toContain('<input');
  });
});

describe('ReUI 主題的五組語意代號（#1132）', () => {
  const reuiVars = loadThemeVars('reui');
  const reuiInput: DesignSystemViewInput = { ...base, vars: reuiVars, theme: 'reui' };
  const reuiView = () => view(reuiInput);

  it('linear 主題沒有新區段', () => {
    expect(view().sections.map((s) => s.id)).not.toContain('layers');
  });

  it('ReUI：層次、文字、狀態、業務狀態、按鈕、密度、黑白灰的對比，舊的狀態色區段由新的狀態取代', () => {
    const ids = reuiView().sections.map((s) => s.id);
    expect(ids).toEqual(expect.arrayContaining(['layers', 'text', 'state', 'status-contract', 'status-receivable', 'status-case', 'controls', 'density', 'contrast']));
    expect(ids).not.toContain('status');
  });

  it('業務狀態的列來自狀態呈現表：每個合約狀態一列，名稱與色調和表一致', () => {
    const rows = section(reuiView(), 'status-contract').rows;
    expect(rows.every((r) => r.value?.kind === 'status' && r.value.label === r.label)).toBe(true);
    // 同名同色的狀態只列一次：承租人與出租人待簽都叫「簽署中」，所以七種狀態在畫面上是六列
    expect(rows.map((r) => r.label)).toEqual([...new Set(rows.map((r) => r.label))]);
    expect(rows).toHaveLength(6);
    expect(section(reuiView(), 'status-contract').note).toContain('6 種');
    const done = rows.find((r) => r.value?.kind === 'status' && r.value.tone === 'success');
    expect(done?.value).toMatchObject({ kind: 'status', maps: '使用「成功」的顏色' });
    const declined = rows.find((r) => r.value?.kind === 'status' && r.value.tone === 'error');
    expect(declined?.value).toMatchObject({ maps: '使用「危險」的顏色' });
  });

  it('字級表的字重讀主題：ReUI 的介面文字與標籤是 400，沒有 500；Linear 仍是 500', () => {
    const texts = (v: ReturnType<typeof view>) => Object.fromEntries(section(v, 'type').rows.map((r) => [r.id, r.value?.kind === 'type' ? r.value.text : '']));
    expect(texts(reuiView())).toMatchObject({ ui: '14px／20px／400', caption: '13px／20px／400' });
    expect(Object.values(texts(reuiView())).join(' ')).not.toContain('／500');
    expect(texts(view())).toMatchObject({ ui: '13px／20px／500', caption: '12px／16px／500' });
  });

  it('密度示範表的狀態與狀態呈現表的合約狀態一致（名稱與色調）', async () => {
    const { DENSITY_ROWS } = await import('@/components/reui/showcase/token-demos');
    const { statusPresentation } = await import('@/lib/status-presentation');
    for (const row of DENSITY_ROWS) expect(row.status, row.contractStatus).toEqual({ label: statusPresentation('contract', row.contractStatus).label, tone: statusPresentation('contract', row.contractStatus).tone });
  });

  it('密度的緊密值來自主題檔的緊密區塊', () => {
    expect(reuiVars['--density-row-height--compact']).toBe('36px');
    expect(reuiVars['--density-row-height']).toBe('44px');
  });

  it('文字對底色的對比列：數值與通過與否同時給出', () => {
    const rows = section(reuiView(), 'contrast').rows;
    expect(rows.length).toBeGreaterThan(3);
    for (const row of rows) expect(row.value).toMatchObject({ kind: 'contrast', pass: true, status: '通過' });
  });
});
