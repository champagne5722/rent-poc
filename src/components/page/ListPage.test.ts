// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Button } from 'antd';
import { describe, expect, it } from 'vitest';
import FilterBar from './FilterBar';
import ListPage, { type ListPageProps } from './ListPage';
import ListPageSkeleton from './ListPageSkeleton';

// 列表頁版型的畫面規則（MIL-279）：頁首在容器外；工具列、表格、空狀態在同一張 Card 內；沒有 intro；
// 頁面已有頁籤時，狀態篩選用 Select。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。

interface Row {
  id: string;
  name: string;
}

const columns = [{ title: '名稱', dataIndex: 'name' }];
const status = {
  value: 'all',
  onChange: () => undefined,
  options: [
    { value: 'all', label: '全部', count: 2 },
    { value: 'open', label: '進行中', count: 1 },
  ],
};

function page(patch: Partial<ListPageProps<Row>> = {}): string {
  return renderToStaticMarkup(
    createElement(ListPage<Row>, {
      header: { title: '測試標題' },
      filter: { status, active: false, onClear: () => undefined },
      table: { rowKey: 'id', columns, dataSource: [{ id: '1', name: '甲物件' }] },
      empty: { description: '尚無資料', action: createElement(Button, null, '建立') },
      ...patch,
    }),
  );
}

describe('ListPage 的容器', () => {
  const html = page();
  const cardStart = html.indexOf('ant-card');

  it('有一張 Card，而且 Card 沒有標題', () => {
    expect(cardStart).toBeGreaterThan(-1);
    expect(html).not.toContain('ant-card-head');
  });

  it('頁首在 Card 外', () => {
    expect(html.indexOf('測試標題')).toBeLessThan(cardStart);
  });

  it('工具列與表格都在 Card 內', () => {
    expect(html.indexOf('ant-segmented')).toBeGreaterThan(cardStart);
    expect(html.indexOf('ant-table')).toBeGreaterThan(cardStart);
    expect(html.indexOf('甲物件')).toBeGreaterThan(cardStart);
  });

  it('沒有 intro 欄位', () => {
    // @ts-expect-error intro 已移除，型別必須擋下
    const withIntro: Partial<ListPageProps<Row>> = { intro: '常駐說明' };
    expect(page(withIntro)).not.toContain('常駐說明');
  });

  it('空狀態在 Card 內，動作維持呼叫端給的 default 按鈕', () => {
    const empty = page({ table: { rowKey: 'id', columns, dataSource: [] } });
    expect(empty.indexOf('尚無資料')).toBeGreaterThan(empty.indexOf('ant-card'));
    expect(empty).not.toContain('ant-btn-primary');
  });

  it('篩選後沒有結果時，「清除篩選」是 default 按鈕', () => {
    const filtered = page({
      filter: { status, active: true, onClear: () => undefined },
      table: { rowKey: 'id', columns, dataSource: [] },
    });
    expect(filtered).toContain('沒有符合篩選條件的資料');
    expect(filtered).not.toContain('ant-btn-primary');
  });
});

describe('FilterBar 的狀態篩選', () => {
  const render = (statusAs?: 'segmented' | 'select') =>
    renderToStaticMarkup(createElement(FilterBar, { status, statusAs, active: false, onClear: () => undefined }));

  it('預設是 Segmented', () => {
    const html = render();
    expect(html).toContain('ant-segmented');
    expect(html).not.toContain('ant-select');
  });

  it('statusAs 是 select 時是 Select，不畫 Segmented，選中項帶筆數', () => {
    const html = render('select');
    expect(html).toContain('ant-select');
    expect(html).not.toContain('ant-segmented');
    expect(html).toContain('全部 2');
  });

  it('沒有 status 時兩種都不畫', () => {
    const html = renderToStaticMarkup(createElement(FilterBar, { active: false, onClear: () => undefined }));
    expect(html).not.toContain('ant-segmented');
    expect(html).not.toContain('ant-select');
  });
});

describe('ListPageSkeleton', () => {
  it('表格的骨架在 Card 內，頁首在 Card 外', () => {
    const html = renderToStaticMarkup(createElement(ListPageSkeleton));
    const cardStart = html.indexOf('ant-card');
    expect(cardStart).toBeGreaterThan(-1);
    expect(html.indexOf('ant-skeleton-button')).toBeLessThan(cardStart);
    expect(html.lastIndexOf('ant-skeleton')).toBeGreaterThan(cardStart);
  });
});
