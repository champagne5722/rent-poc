import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import InfoTemplate, { type InfoTemplateProps } from './InfoTemplate';
import ListTemplate from './ListTemplate';
import SingleTemplate, { type SingleTemplateProps } from './SingleTemplate';

// ReUI 預設尺寸的試做（#1132）：theme="reui" 時範本帶 data-theme="reui"、區塊是 ReUI 的卡片，並出現換主題的開關。
// 沒傳 theme 的頁面（其他後台頁面）與原本完全相同：沒有 data-theme、沒有開關、沒有卡片。

const noop = () => undefined;
const single: SingleTemplateProps = {
  title: '設計系統',
  variant: 'showcase',
  sections: [{ id: 'a', title: '區段甲', rows: [{ id: 'r', label: '一列', value: { kind: 'text', text: '1px' } }] }],
};
const info: InfoTemplateProps = {
  list: { label: '列表', href: '/l' },
  title: '標題',
  progress: { done: 1, total: 3 },
  aside: { list: { title: '步驟', items: [{ key: 'a', title: '第一步', state: 'current' }, { key: 'b', title: '第二步', state: 'todo' }] } },
  sections: [
    { kind: 'facts', id: 'f', title: '基本資料', facts: [{ label: '名稱', value: '甲' }] },
    { kind: 'form', id: 'form', title: '填寫', onSubmit: noop, fields: [{ type: 'date', name: 'd', label: '日期', onChange: noop }] },
  ],
};
const render = (el: Parameters<typeof renderToStaticMarkup>[0]) => renderToStaticMarkup(el);

describe('ReUI 預設尺寸', () => {
  it('沒傳 theme：沒有 data-theme、沒有卡片、沒有開關', () => {
    for (const out of [render(createElement(SingleTemplate, single)), render(createElement(InfoTemplate, info))]) {
      expect(out).not.toContain('data-theme');
      expect(out).not.toContain('data-slot="card"');
      expect(out).not.toContain('theme-switch');
    }
  });

  it('單欄：每個區段是一張卡片，標題在卡片標題裡，頁首有開關', () => {
    const out = render(createElement(SingleTemplate, { ...single, theme: 'reui' }));
    expect(out).toContain('data-theme="reui"');
    expect(out).toContain('data-ds="linear"');
    expect(out).toMatch(/data-slot="card"[\s\S]*data-slot="card-title"[\s\S]*<h2[^>]*>區段甲<\/h2>/);
    expect(out).toContain('data-slot="theme-switch"');
  });

  it('資訊頁：每個區段是一張卡片，標題是 h2，右欄的目前步驟有標記', () => {
    const out = render(createElement(InfoTemplate, { ...info, theme: 'reui' }));
    expect(out).toContain('data-theme="reui"');
    expect(out.match(/data-slot="card"/g)?.length).toBe(2);
    expect(out).toMatch(/<h2[^>]*>基本資料<\/h2>/);
    expect(out).toMatch(/aria-current="step"[^>]*data-current="true"|data-current="true"[^>]*aria-current="step"/);
    expect(out).toContain('data-slot="progress"');
  });

  it('列表：列放在一張卡片裡', () => {
    const out = render(createElement(ListTemplate, { title: '列表', theme: 'reui', views: [{ id: 'v', label: '全部', emptyText: '沒有', rows: [{ id: '1', title: '甲' }] }] }));
    expect(out).toContain('data-theme="reui"');
    expect(out).toContain('data-slot="card"');
  });
});
