import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import SingleTemplate, { type SingleSection, type SingleTemplateProps } from './SingleTemplate';

// 單欄版型的結構（#1132，#1128 第三節；G8、G14 的伺服器端部分）。尺寸與改色後的值由渲染後量測驗（e2e/flows/design-system-settings.e2e.ts）。

const noop = () => undefined;
const sections: SingleSection[] = [
  {
    id: 'brand',
    title: '品牌色',
    action: { label: '還原成預設', onClick: noop },
    rows: [
      {
        id: 'brand',
        label: '品牌色',
        value: { kind: 'colorInput', value: '#5e6ad2', swatch: '#5e6ad2', invalid: false, inputLabel: '品牌色的色碼', pickerLabel: '選擇品牌色', onChange: noop },
      },
      { id: 'text-on-brand', label: '品牌色上的白色文字', value: { kind: 'check', pass: true, status: '通過', text: '4.70:1，至少要 4.5:1' } },
    ],
    notice: '',
  },
  {
    id: 'color',
    title: '顏色',
    rows: [
      { id: '--card', label: '卡片底色', value: { kind: 'color', hex: '#ffffff' } },
    ],
  },
];
const html = (props: Partial<SingleTemplateProps> = {}) =>
  renderToStaticMarkup(createElement(SingleTemplate, { title: '設計系統', variant: 'settings', sections, action: { label: '儲存', onClick: noop }, ...props }));
const PRIMARY = /data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g;
const headerOf = (out: string) => out.slice(out.indexOf('<header'), out.indexOf('</header>'));

describe('單欄版型的結構', () => {
  it('寫出 data-template="single" 與 data-variant，頁首是唯一的 h1', () => {
    const out = html();
    expect(out).toContain('data-template="single"');
    expect(out).toContain('data-variant="settings"');
    expect(out).toContain('data-ds="linear"');
    expect(out.match(/<h1/g)).toHaveLength(1);
  });

  it('沒有右欄', () => {
    expect(html()).not.toContain('page-aside');
  });

  it('區段由上而下，標題是 h2', () => {
    const titles = [...html().matchAll(/<h2[^>]*>([^<]*)<\/h2>/g)].map((m) => m[1]);
    expect(titles).toEqual(['品牌色', '顏色']);
  });

  it('主要動作只有一個，在頁首右端（G14）；區段的動作是次要按鈕', () => {
    const out = html();
    expect(out.match(PRIMARY)).toHaveLength(1);
    expect(headerOf(out)).toContain('儲存');
    expect(headerOf(out)).not.toContain('還原成預設');
    expect(out).toMatch(/data-variant="outline"[^>]*>還原成預設|>還原成預設/);
  });

  it('主要動作停用時按鈕帶 disabled', () => {
    expect(headerOf(html({ action: { label: '儲存', onClick: noop, disabled: true } }))).toMatch(/<button[^>]*disabled/);
  });

  it('可填欄位只有品牌色的選色器與色碼輸入框各一個（G8）', () => {
    const out = html();
    expect(out.match(/<input[^>]*type="color"/g)).toHaveLength(1);
    expect(out.match(/<input[^>]*type="text"/g)).toHaveLength(1);
    expect(out).toContain('aria-label="品牌色的色碼"');
  });

  it('色碼不合法時輸入框標成錯誤，並指到錯誤說明', () => {
    const invalid: SingleSection = {
      ...sections[0],
      rows: [{ ...sections[0].rows[0], value: { kind: 'colorInput', value: '#12', swatch: '#5e6ad2', invalid: true, inputLabel: '品牌色的色碼', pickerLabel: '選擇品牌色', onChange: noop } }],
      error: { title: '色碼必須是 # 加六位十六進位，例如 #5e6ad2', lines: [] },
    };
    const out = html({ sections: [invalid] });
    const describedBy = /aria-invalid="true"[^>]*aria-describedby="([^"]+)"|aria-describedby="([^"]+)"[^>]*aria-invalid="true"/.exec(out);
    expect(describedBy).not.toBeNull();
    const id = describedBy?.[1] ?? describedBy?.[2];
    expect(out).toMatch(new RegExp(`id="${id}"[^>]*role="alert"|role="alert"[^>]*id="${id}"`));
    expect(out).toContain('色碼必須是 # 加六位十六進位');
  });

  it('對比不合格：每一項寫一行，檢查列寫「未通過」', () => {
    const failing: SingleSection = {
      ...sections[0],
      rows: [{ id: 'text-on-brand', label: '品牌色上的白色文字', value: { kind: 'check', pass: false, status: '未通過', text: '3.96:1，至少要 4.5:1' } }],
      error: { title: '對比不足，不能儲存', lines: ['品牌色上的白色文字 3.96:1，至少要 4.5:1'] },
    };
    const out = html({ sections: [failing] });
    expect(out).toContain('未通過');
    expect(out).toContain('對比不足，不能儲存');
    expect(out).toContain('品牌色上的白色文字 3.96:1，至少要 4.5:1');
  });

  it('回饋的容器一直在（role="status"），內容出現時報讀器才會讀', () => {
    expect(html()).toContain('role="status"');
    expect(html({ sections: [{ ...sections[0], notice: '已儲存' }] })).toMatch(/role="status"[^>]*>已儲存/);
  });

  it('色塊與色碼並列，不只靠顏色', () => {
    const out = html();
    expect(out).toContain('fill="#ffffff"');
    expect(out).toContain('>#ffffff<');
  });

  it('notice：只顯示原因，沒有區段、可填欄位與主要動作', () => {
    const out = html({ notice: '只有平台營運者身分能開啟設計系統。' });
    expect(out).toContain('只有平台營運者身分能開啟設計系統。');
    expect(out).not.toContain('<h2');
    expect(out).not.toContain('<input');
    expect(out.match(PRIMARY)).toBeNull();
  });

  it('有上一層時頁首是麵包屑，內容欄仍有唯一的 h1', () => {
    const out = html({ crumb: { label: '設計系統', href: '/settings/design-system' }, title: '品牌色' });
    expect(headerOf(out)).toMatch(/<a[^>]*href="\/settings\/design-system"[^>]*>設計系統/);
    expect(headerOf(out)).toContain('品牌色');
    expect(out.match(/<h1/g)).toHaveLength(1);
  });
});
