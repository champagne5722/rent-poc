// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { ListConfig } from '@/lib/list-workspace/types';
import { readRepoFile } from '@/lib/ui-structure/source-scan';
import ListWorkspace from './ListWorkspace';

// 共用列表工作區的元件測試（#871，從 #849 移過來）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。
// 分組、篩選、排序的計算在 src/lib/list-workspace/view.test.ts；點一列開摘要在 e2e/flows/usability.e2e.ts。

interface Fruit { id: string; name: string; state: 'open' | 'done' }
const ROWS: Fruit[] = [
  { id: '1', name: '蘋果', state: 'done' },
  { id: '2', name: '香蕉', state: 'open' },
  { id: '3', name: '芒果', state: 'open' },
];
const BASE: ListConfig<Fruit> = {
  key: 'fruit',
  title: '水果',
  rowId: (r) => r.id,
  rowName: (r) => r.name,
  groupings: [{ id: 'state', label: '狀態', keyOf: (r) => r.state, groups: [{ key: 'open', label: '進行中' }, { key: 'done', label: '已結束' }] }],
  filters: [{ kind: 'text', id: 'name', label: '名稱', textOf: (r) => r.name }],
  columns: [{ id: 'id', label: '編號', defaultOn: true, render: (r) => `編號 ${r.id}` }],
  orders: [{ id: 'name', label: '名稱', compare: (a, b) => a.name.localeCompare(b.name) }],
  presets: [{ id: 'all', label: '全部', state: {} }],
  primary: (r) => r.name,
  open: { href: (r) => `/fruit/${r.id}` },
  empty: { reason: '還沒有水果。', action: { label: '前往市場', href: '/market' } },
};
const render = (config: Partial<ListConfig<Fruit>> = {}, rows = ROWS) =>
  renderToStaticMarkup(createElement(ListWorkspace<Fruit>, { config: { ...BASE, ...config }, rows }));

describe('ListWorkspace', () => {
  it('分組照設定的順序，標題帶筆數', () => {
    const text = render().replace(/<[^>]+>/g, '|');
    expect(text.indexOf('進行中')).toBeGreaterThan(-1);
    expect(text.indexOf('進行中')).toBeLessThan(text.indexOf('已結束'));
    expect(text).toMatch(/進行中\|+2\|/);
    expect(text).toMatch(/已結束\|+1\|/);
  });

  it('沒有設摘要時，一列是連到詳情的連結', () => {
    const html = render();
    expect(html).toMatch(/<a[^>]*href="\/fruit\/2"/);
  });

  it('設了摘要時，一列是按鈕，不換頁', () => {
    const html = render({ open: { peek: (r) => r.name } });
    expect(html).toMatch(/data-list-row[^>]*><button type="button"/);
    expect(html).not.toContain('/fruit/');
  });

  it('儲存格有互動時，整列的點擊區是蓋在底下的按鈕，按鈕不放在按鈕裡（#1111）', () => {
    const columns = [{ id: 'act', label: '動作', defaultOn: true, interactive: true, render: (r: Fruit) => createElement('button', { type: 'button' }, `吃 ${r.name}`) }];
    const html = render({ open: { peek: (r) => r.name }, columns });
    expect(html).not.toMatch(/<button\b(?:(?!<\/button>)[\s\S])*<button\b/);
    expect(html).toMatch(/data-list-row[^>]*><button type="button" class="absolute inset-0/);
    expect(html.match(/pointer-events-auto/g)).toHaveLength(ROWS.length);
  });

  it('設了摘要又給了 direct 時，有目的地的列直接換頁（一次點擊），沒有目的地的列仍開摘要（#874）', () => {
    const html = render({ open: { peek: (r) => r.name, direct: (r) => (r.id === '2' ? `/fruit/${r.id}` : null) } });
    expect(html).toMatch(/<a[^>]*href="\/fruit\/2"[^>]*>/);
    expect(html.match(/<a[^>]*href="\/fruit\//g)).toHaveLength(1);
    expect(html.match(/data-list-row[^>]*><button type="button"/g)).toHaveLength(2);
  });

  it('設了連結點擊（href）又有互動儲存格時，整列連結墊在底下，儲存格的按鈕不在連結裡（#1158）', () => {
    const columns = [{ id: 'act', label: '動作', defaultOn: true, interactive: true, render: (r: Fruit) => createElement('button', { type: 'button' }, `吃 ${r.name}`) }];
    const html = render({ columns });
    expect(html).not.toMatch(/<a\b(?:(?!<\/a>)[\s\S])*<button\b/);
    expect(html).toMatch(/data-list-row[^>]*><a class="absolute inset-0[^"]*" href="\/fruit\/1"/);
    expect(html.match(/pointer-events-auto/g)).toHaveLength(ROWS.length);
    expect(html.match(/<a\b/g)).toHaveLength(ROWS.length);
    // 儲存格本身不吃點擊，只有裡面的按鈕吃，空白處點得到底下的整列連結
    expect(html).toContain('[&amp;&gt;*]:pointer-events-auto');
    expect(html).not.toMatch(/class="[^"]*(?<![:\w-])pointer-events-auto/);
  });

  it('設了摘要與 direct、有互動儲存格時，有目的地的列也是墊在底下的連結（#1158）', () => {
    const columns = [{ id: 'act', label: '動作', defaultOn: true, interactive: true, render: (r: Fruit) => createElement('button', { type: 'button' }, `吃 ${r.name}`) }];
    const html = render({ open: { peek: (r) => r.name, direct: (r) => (r.id === '2' ? `/fruit/${r.id}` : null) }, columns });
    expect(html).not.toMatch(/<a\b(?:(?!<\/a>)[\s\S])*<button\b/);
    expect(html).toMatch(/<a class="absolute inset-0[^"]*" href="\/fruit\/2"/);
  });

  it('沒有互動儲存格的列表不變：整列是連結本身，沒有墊底的層（#1158）', () => {
    const html = render();
    expect(html).toMatch(/data-list-row[^>]*><a class="flex min-h-11[^"]*" href="\/fruit\/1"/);
    expect(html).not.toContain('pointer-events-auto');
    expect(html).not.toContain('absolute inset-0');
  });

  it('互動欄的儲存格不截斷，按鈕不會被裁掉；一般欄仍截斷（#1158）', () => {
    const columns = [
      { id: 'act', label: '動作', defaultOn: true, interactive: true, render: () => 'A' },
      { id: 'id', label: '編號', defaultOn: true, render: () => 'B' },
    ];
    const html = render({ columns });
    const spans = html.match(/<span class="[^"]*shrink-0 items-center[^"]*">/g) ?? [];
    expect(spans.filter((s) => s.includes('pointer-events-auto')).every((s) => !s.includes('truncate'))).toBe(true);
    expect(spans.filter((s) => !s.includes('pointer-events-auto')).every((s) => s.includes('truncate'))).toBe(true);
  });

  it('填滿工作區卡片：沒有自己的外框與最小高度，頁首在捲動區外，只有一個捲動區', () => {
    const html = render();
    expect(html).toMatch(/class="[^"]*\bframe-fill\b/);
    expect(html).not.toMatch(/rounded-xl border|min-h-\[480px\]/);
    expect(html.match(/data-scroll-region/g)).toHaveLength(1);
    expect(html.indexOf('<h1')).toBeLessThan(html.indexOf('data-scroll-region'));
  });

  it('使用者不能改分組與排序的列表，沒有工具列', () => {
    expect(render()).toContain('顯示');
    const fixed = render({ fixedView: true, filters: [] });
    expect(fixed).not.toContain('顯示');
    expect(fixed).toContain('進行中');
  });

  it('沒有資料時寫原因與去處', () => {
    const html = render({}, []);
    expect(html).toContain('還沒有水果。');
    expect(html).toMatch(/<a[^>]*href="\/market"[^>]*>前往市場/);
  });

  it('列上操作預設第一個直接顯示，其餘收進選單', () => {
    const html = render({ rowActions: () => [{ id: 'a', label: '開啟', onSelect: () => undefined }, { id: 'b', label: '封存', onSelect: () => undefined }] });
    expect(html).toContain('aria-label="開啟：蘋果"');
    expect(html).toContain('aria-label="更多操作：蘋果"');
  });

  it('設了 rowMenu 時，列上操作全部收進一個選單，按鈕的名稱帶選單名稱與列名', () => {
    const html = render({ rowMenu: { label: '發起流動' }, rowActions: (r) => (r.id === '1' ? [{ id: 'a', label: '新增租賃', onSelect: () => undefined }] : []) });
    expect(html).toContain('aria-label="發起流動：蘋果"');
    expect(html).not.toContain('aria-label="新增租賃：蘋果"');
    // 沒有動作的列沒有選單按鈕
    expect(html).not.toContain('aria-label="發起流動：香蕉"');
  });

  it('不用 antd', () => {
    expect(readRepoFile('src/components/list-workspace/ListWorkspace.tsx')).not.toMatch(/from '(antd|@ant-design)/);
  });
});
