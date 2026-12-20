import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import ListSkeleton from './ListSkeleton';
import ListTemplate, { type ListView } from './ListTemplate';

// 列表版型的結構（#1130，G8、G14、G16 的伺服器端部分）。尺寸與點擊後的網址由渲染後量測驗（e2e/flows/design-system-list.e2e.ts）。

const views: ListView[] = [
  {
    id: 'open',
    label: '待核對',
    rows: [
      { id: 'a', href: '/desk/items/a', title: '甲組織', details: ['出租權源', '建號 1'], status: { label: '待核對', tone: 'progress' }, trailing: { text: '2 日', warn: true } },
      { id: 'b', href: '/desk/items/b', title: '乙組織' },
    ],
    emptyText: '沒有待核對的項目。',
  },
  { id: 'resolved', label: '已結案', rows: [], emptyText: '還沒有結案的項目。' },
];
const html = (props: Partial<Parameters<typeof ListTemplate>[0]> = {}) => renderToStaticMarkup(createElement(ListTemplate, { title: '審核台', views, ...props }));

describe('列表版型的結構', () => {
  it('寫出 data-template="list" 與主題開關，頁首是一個 h1', () => {
    const out = html();
    expect(out).toContain('data-template="list"');
    expect(out).toContain('data-ds="linear"');
    expect(out.match(/<h1/g)).toHaveLength(1);
    expect(out).toContain('data-slot="page-header"');
  });

  it('沒有右欄', () => {
    expect(html()).not.toContain('page-aside');
  });

  it('沒有可填元素（G8）：篩選列只有檢視分頁', () => {
    expect(html()).not.toMatch(/<(input|select|textarea)\b|contenteditable|role="(combobox|textbox)"/);
  });

  it('列是連到詳情的連結，整列可點（G16）', () => {
    const out = html();
    expect(out).toMatch(/<a [^>]*href="\/desk\/items\/a"/);
    expect(out).toMatch(/<a [^>]*href="\/desk\/items\/b"/);
    expect(out).not.toContain('role="dialog"');
  });

  it('沒有傳 action 時頁首沒有主要動作；傳了就一個，在頁首內（G14）', () => {
    const primary = /data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g;
    expect(html()).not.toMatch(primary);
    const out = html({ action: { label: '新增', href: '/x/new' } });
    expect(out.match(primary)).toHaveLength(1);
    const header = out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    expect(header).toContain('新增');
  });

  it('檢視分頁帶筆數；只有一個檢視時不畫篩選列', () => {
    expect(html()).toContain('data-slot="filter-bar"');
    expect(html({ views: [views[0]] })).not.toContain('data-slot="filter-bar"');
  });

  it('沒有列時顯示空狀態說明', () => {
    expect(html({ views: [{ ...views[0], rows: [] }] })).toContain('沒有待核對的項目。');
  });

  it('notice：只顯示原因，沒有篩選列與列', () => {
    const out = html({ notice: '只有平台營運者能開啟' });
    expect(out).toContain('只有平台營運者能開啟');
    expect(out).not.toContain('filter-bar');
    expect(out).not.toContain('甲組織');
  });

  it('骨架用同一個外框與篩選列、沒有連結', () => {
    const out = renderToStaticMarkup(createElement(ListSkeleton, { title: '審核台' }));
    expect(out).toContain('data-template="list"');
    expect(out).toContain('data-slot="filter-bar"');
    expect(out).not.toContain('<a ');
  });

  describe('多層的麵包屑（設計系統的版型示範頁，#1132）', () => {
    const header = (out: string) => out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    const crumb = { label: '設計系統', href: '/settings/design-system', trail: [{ label: '版型', href: '/settings/design-system#single-templates' }] };
    it('頁首依序是第一層、中間層、這一頁，前兩層是連結', () => {
      const out = header(html({ crumb, title: '列表' }));
      expect(out).toMatch(/href="\/settings\/design-system"[^>]*>設計系統<[\s\S]*href="\/settings\/design-system#single-templates"[^>]*>版型<[\s\S]*>列表</);
    });
    it('頁面仍有唯一的 h1', () => {
      expect(html({ crumb, title: '列表' }).match(/<h1/g)).toHaveLength(1);
    });
  });

  it('頁首的主要動作是預設尺寸（28px，G9），和單欄、資訊頁一樣', () => {
    const out = html({ action: { label: '建立合約', href: '/x' } });
    const header = out.slice(out.indexOf('<header'), out.indexOf('</header>'));
    expect(header).toMatch(/data-size="default"[^>]*>建立合約|>建立合約/);
    expect(header).not.toContain('data-size="sm"');
  });

  it('選中的檢視分頁指到它控制的列表（aria-controls 對得到 id，axe 的 aria-valid-attr-value）', () => {
    const out = html();
    const selected = /<button[^>]*aria-selected="true"[^>]*>/.exec(out)?.[0] ?? '';
    const controls = /aria-controls="([^"]+)"/.exec(selected)?.[1];
    expect(controls).toBeTruthy();
    expect(out).toContain(`id="${controls}"`);
    expect(out.slice(out.indexOf(`id="${controls}"`))).toContain('甲組織');
  });
});
