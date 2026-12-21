import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { demoListComposition, contractTables, type DemoListParams } from '@/lib/design-system/demo-list';
import { listFiles, readRepoFile, stripComments } from '@/lib/ui-structure/source-scan';
import ListTemplate, { type ListTemplateProps } from './ListTemplate';

// 列表版型的資料表（#1222）的結構。規則在 list-table.test.ts，點擊、焦點與尺寸由渲染後量測驗（e2e/flows/design-system-reui.e2e.ts）。

const render = (props: ListTemplateProps) => renderToStaticMarkup(createElement(ListTemplate, { theme: 'reui', ...props }));
const composition = (params: DemoListParams = {}) => render(demoListComposition({ params }));
const demo = () => render({ title: '列表', views: [], tables: contractTables() });
const filterBar = (out: string) => out.slice(out.indexOf('data-slot="filter-bar"'), out.indexOf('data-slot="tabs-content"'));
const bodyRows = (out: string) => out.slice(out.indexOf('<tbody')).split('data-slot="table-row"').slice(1);

describe('資料表', () => {
  it('搜尋框與兩個篩選在篩選列；篩選列以外沒有可以填寫的欄位（G8）', () => {
    const out = demo();
    expect(filterBar(out)).toMatch(/<input[^>]*type="search"/);
    expect(filterBar(out).match(/data-facet="/g)).toHaveLength(2);
    expect(out.replace(filterBar(out), '')).not.toMatch(/<(input|select|textarea)\b|role="(combobox|textbox|checkbox)"/);
  });

  it('工具列的左右內縮與表格第一格、頁尾相同（16px），不用內容欄的 24px；規則在 theme-reui.css，Linear 版沒有，維持內容欄的內縮（#1222）', () => {
    for (const out of [demo(), composition({ select: 'multi' })]) {
      const bar = /<div[^>]*data-slot="filter-bar"[^>]*>/.exec(out)![0];
      expect(bar).toContain('data-inset="table"');
      expect(out).toMatch(/data-slot="list-footer"[^>]*\bpx-4\b/);
      expect(readRepoFile('src/components/reui/theme-reui.css')).toMatch(/\[data-slot='filter-bar'\]\[data-inset='table'\]\s*\{\s*padding-inline: var\(--card-inset-x\)/);
      expect(readRepoFile('src/components/reui/theme-linear.css')).not.toContain("data-inset='table'");
    }
  });

  it('搜尋框有看得見的標籤，用 for 與 id 對起來，並有 name（F1、F2）', () => {
    const bar = filterBar(demo());
    const id = /<input[^>]*\bid="([^"]+)"/.exec(bar)?.[1];
    expect(bar).toContain(`for="${id}"`);
    expect(bar).toMatch(/<label[^>]*>搜尋<\/label>/);
    expect(bar).toMatch(/<input[^>]*name="search"/);
  });

  it('不用 title 當提示（H18），每個欄位標題都有 scope（A13），列高不受儲存格的上下內距影響', () => {
    for (const out of [demo(), composition({ select: 'multi' })]) {
      const table = out.slice(out.indexOf('<table'), out.indexOf('</table>'));
      expect(table).not.toMatch(/ title="/);
      for (const th of table.match(/<th [^>]*>/g)!) expect(th).toContain('scope="col"');
      for (const td of table.match(/<td [^>]*>/g)!) expect(td).toMatch(/\bpy-0\b/);
    }
  });

  it('每一欄都能排序：是按鈕，欄位標題寫出目前的方向，至多一欄有方向', () => {
    const heads = [...demo().matchAll(/<th [^>]*aria-sort="(\w+)"[^>]*><button/g)].map((m) => m[1]);
    expect(heads).toEqual(['none', 'none', 'none', 'none', 'none', 'descending']);
  });

  it('每一列只有一個連結，是物件名稱，蓋滿整列；預設一頁 10 列', () => {
    const rows = bodyRows(demo());
    expect(rows).toHaveLength(10);
    for (const row of rows) {
      expect(row.match(/<a /g)).toHaveLength(1);
      expect(row).toMatch(/<a [^>]*class="[^"]*after:absolute after:inset-0/);
    }
    expect(rows[0]).toContain('信義路三段 120 號 5 樓');
  });

  it('底部寫總筆數與範圍、每頁筆數、第幾頁；第 1 頁時上一頁停用', () => {
    const out = demo();
    const total = contractTables()[0].rows.length;
    expect(out).toContain(`共 ${total} 筆，第 1 到 10 筆`);
    expect(out).toMatch(/每頁 (<!-- -->)?10(<!-- -->)? 筆/);
    expect(out).toMatch(/<button[^>]*aria-disabled="true"[^>]*data-step="prev"[^>]*>.*?上一頁/);
    expect(out).toMatch(/<button[^>]*data-step="next"[^>]*>.*?下一頁/);
    expect(out.match(/aria-disabled="true"/g)).toHaveLength(1);
  });

  it('等太久用警示色，沒到的用次要文字色；金額靠右、日期是 time', () => {
    const out = composition();
    expect(out).toMatch(/class="text-warning tabular-nums">等 (<!-- -->)?6/);
    expect(out).toMatch(/class="text-muted-foreground tabular-nums">等 (<!-- -->)?2/);
    expect(out).toMatch(/<td [^>]*class="[^"]*text-right[^"]*"[^>]*data-kind="amount"[^>]*><span[^>]*>25,000 元/);
    expect(out).toMatch(/<time[^>]*dateTime="2026-12-19"[^>]*>2026-12-19<\/time>/i);
  });

  it('頁首至多一個主要按鈕，表格與工具列沒有（G14）', () => {
    for (const out of [composition(), composition({ select: 'multi' })]) {
      const primary = /data-slot="button"[^>]*data-variant="default"|data-variant="default"[^>]*data-slot="button"/g;
      expect(out.match(primary)).toHaveLength(1);
      expect(out.slice(out.indexOf('<header'), out.indexOf('</header>'))).toMatch(primary);
    }
  });
});

describe('四種狀態', () => {
  it('載入中：欄位標題還在，內容是骨架，工具列停用，沒有分頁', () => {
    const out = composition({ state: 'loading' });
    expect(out).toContain('aria-busy="true"');
    expect(out).toContain('data-slot="skeleton"');
    expect(filterBar(out)).toMatch(/<input[^>]*disabled=""/);
    expect(out).not.toContain('data-slot="list-footer"');
    // 載入中不用 live region 播報（A9）
    expect(out).toMatch(/role="progressbar"[^>]*aria-label="載入中"/);
    expect(out).not.toContain('<a href="/settings/design-system/templates/info"');
  });
  it('錯誤：寫原因並能重新載入', () => {
    const out = composition({ state: 'error' });
    expect(out).toContain('role="alert"');
    expect(out).toMatch(/<a href="\/settings\/design-system\/compositions\/list"[^>]*>重新載入<\/a>/);
    expect(out).not.toContain('<table');
  });
  it('空：寫原因，沒有表格與分頁', () => {
    const out = composition({ state: 'empty' });
    expect(out).toContain('還沒有合約。');
    expect(out).not.toMatch(/<table|data-slot="list-footer"/);
  });
});

describe('勾選多筆（選用，預設關閉）', () => {
  it('一般：沒有勾選欄與批次操作', () => {
    for (const out of [composition(), demo()]) expect(out).not.toMatch(/role="checkbox"|data-slot="batch-bar"/);
  });
  it('可勾選多筆：欄位標題一個整頁勾選框，每一列一個，名稱含物件名稱；還沒選時沒有批次動作', () => {
    const out = composition({ select: 'multi' });
    expect(out).toMatch(/role="checkbox"[^>]*aria-label="選取這一頁"|aria-label="選取這一頁"[^>]*role="checkbox"/);
    expect(bodyRows(out)).toHaveLength(10);
    for (const row of bodyRows(out)) expect(row).toMatch(/aria-label="選取 [^"]+"/);
    expect(bodyRows(out)[0]).toContain('aria-label="選取 信義路三段 120 號 5 樓"');
    expect(out).not.toContain('取消選取');
  });
  it('真實頁面沒有開啟它：展示站以外，沒有檔案把 selection 傳給列表版型', () => {
    const files = [...listFiles('src/app', (p) => p.endsWith('.tsx')), ...listFiles('src/components', (p) => p.endsWith('.tsx'))].filter((p) => !/\.test\./.test(p) && !p.startsWith('src/components/reui/templates/'));
    const users = files.filter((p) => stripComments(readRepoFile(p)).includes('templates/ListTemplate'));
    expect(users).toContain('src/components/DeskQueue.tsx');
    expect(selectionUsers(users, (p) => stripComments(readRepoFile(p)))).toEqual([]);
    // 故意寫錯：真實頁面開了就抓得到，展示站不算
    expect(selectionUsers(['src/components/DeskQueue.tsx', 'src/components/design-system-settings/X.tsx'], () => '<ListTemplate selection={{ actions: [] }} />')).toEqual(['src/components/DeskQueue.tsx']);
    expect(selectionUsers(['src/components/DeskQueue.tsx'], () => 'const props = { selection: x }; <ListTemplate {...props} />')).toEqual(['src/components/DeskQueue.tsx']);
  });
});

/** 展示站以外，用列表版型又寫了 selection 的檔案。 */
function selectionUsers(files: readonly string[], read: (path: string) => string): string[] {
  return files.filter((p) => !p.startsWith('src/components/design-system-settings/') && /\bselection\s*[=:]/.test(read(p)));
}
