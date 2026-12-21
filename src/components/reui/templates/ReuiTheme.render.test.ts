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

  it('標題三級：頁首的 h1 是頁面標題、群組與右欄的 h2 是區塊標題，都由主題檔的代號決定字級', () => {
    const gallery: SingleTemplateProps = { ...single, sections: [{ id: 'g', title: '表單與輸入', rows: [], gallery: [{ id: 'x', title: '按鈕', description: '說明', href: '/x' }] }] };
    const out = render(createElement(SingleTemplate, { ...gallery, theme: 'reui' }));
    expect(out).toMatch(/<h1[^>]*data-type="page-title"[^>]*>設計系統<\/h1>/);
    expect(out).toMatch(/<h2[^>]*data-type="title"[^>]*>表單與輸入<\/h2>/);
    expect(out).not.toMatch(/<h[12][^>]*class="[^"]*font-medium/);
    const infoOut = render(createElement(InfoTemplate, { ...info, theme: 'reui' }));
    expect(infoOut).toMatch(/<h2[^>]*data-type="title"[^>]*>步驟<\/h2>/);
    // 其他主題維持原樣
    expect(render(createElement(SingleTemplate, gallery))).not.toContain('data-type="page-title"');
  });

  it('頁首右端的間距讀代號：預設值 10px 在 theme-linear.css，reui 是 12px', () => {
    expect(render(createElement(SingleTemplate, { ...single, theme: 'reui' }))).toContain('pr-(--header-edge-x)');
    expect(render(createElement(SingleTemplate, single))).toContain('pr-(--header-edge-x)');
  });

  it('頁首的側欄開關與頁面名稱之間有一條直的分隔線（sidebar-08 的頁首），麵包屑與 h1 都有；Linear 版沒有', () => {
    const header = (out: string) => out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    for (const props of [single, { ...single, crumb: { label: '上層', href: '/u' } }]) {
      expect(header(render(createElement(SingleTemplate, { ...props, theme: 'reui' })))).toMatch(/^<header[^>]*><div[^>]*data-orientation="vertical"[^>]*data-slot="separator"|^<header[^>]*><div[^>]*data-slot="separator"[^>]*data-orientation="vertical"/);
      expect(header(render(createElement(SingleTemplate, props)))).not.toContain('data-slot="separator"');
    }
  });

  it('單欄的連結帶 data-slot="setting-link"，主題檔補到點擊目標的最小邊長', () => {
    const linked: SingleTemplateProps = { ...single, sections: [{ id: 'l', title: '連結', rows: [{ id: 'r', label: '代號', value: { kind: 'link', href: '/t', text: '查看' } }] }] };
    expect(render(createElement(SingleTemplate, { ...linked, theme: 'reui' }))).toMatch(/<a[^>]*data-slot="setting-link"[^>]*>查看<\/a>/);
  });

  it('Linear 版的目前步驟與原本相同：沒有品牌色的底與文字，項目名稱 font-medium；reui 版由主題檔上色，項目名稱 font-semibold', () => {
    const linear = render(createElement(InfoTemplate, info));
    expect(linear).not.toContain('bg-primary');
    expect(linear).not.toContain('text-primary');
    expect(linear).not.toContain('data-current');
    expect(linear).toMatch(/<span class="[^"]*font-medium[^"]*">第一步<\/span>/);
    expect(linear).not.toContain('font-semibold">第一步');
    const reui = render(createElement(InfoTemplate, { ...info, theme: 'reui' }));
    expect(reui).not.toContain('bg-primary/10');
    expect(reui).toMatch(/data-current="true"/);
    expect(reui).toMatch(/<span class="[^"]*font-semibold[^"]*">第一步<\/span>/);
  });

  it('單欄的區段說明：Linear 版的內距維持原樣（pt-3 pb-1），reui 版上下一致（py-3）', () => {
    const note: SingleTemplateProps = { ...single, sections: [{ id: 'n', title: '說明', note: '一句話', rows: [{ id: 'r', label: '一列' }] }] };
    expect(render(createElement(SingleTemplate, note))).toMatch(/data-type="hint" class="px-4 pt-3 pb-1"/);
    expect(render(createElement(SingleTemplate, { ...note, theme: 'reui' }))).toMatch(/data-type="hint" class="px-4 py-3"/);
  });

  it('單欄的動作完成回饋：reui 沒有內容時不佔版面（區段之間的間距才一致），Linear 維持原樣；總覽卡片沒有多餘的間距', () => {
    const quiet: SingleTemplateProps = { ...single, sections: [{ id: 'q', title: '安靜', rows: [], notice: '' }] };
    expect(render(createElement(SingleTemplate, { ...quiet, theme: 'reui' }))).toMatch(/<p role="status" class="sr-only"><\/p>/);
    expect(render(createElement(SingleTemplate, quiet))).toMatch(/<p role="status" class="mt-2 min-h-5 text-muted-foreground"><\/p>/);
    const gallery: SingleTemplateProps = { ...single, sections: [{ id: 'g', title: '群組', rows: [], gallery: [{ id: 'x', title: '按鈕', description: '說明', href: '/x', specimen: 'button' }] }] };
    expect(render(createElement(SingleTemplate, { ...gallery, theme: 'reui' }))).toMatch(/data-slot="gallery-card"[^>]*class="[^"]*\bgap-0\b/);
  });

  it('列表：列放在一張卡片裡', () => {
    const out = render(createElement(ListTemplate, { title: '列表', theme: 'reui', views: [{ id: 'v', label: '全部', emptyText: '沒有', rows: [{ id: '1', title: '甲' }] }] }));
    expect(out).toContain('data-theme="reui"');
    expect(out).toContain('data-slot="card"');
  });
});
