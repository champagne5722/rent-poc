// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { EQUIPMENT_AFTER_ESTABLISHED_NOTE } from '@/lib/properties/editor-form';
import NoAccess from '@/components/page/NoAccess';
import PropertyNewPage from './PropertyNewPage';

// 登錄物件的獨立表單頁（#273）。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties/new',
}));

const html = renderToStaticMarkup(createElement(PropertyNewPage));

describe('登錄物件頁', () => {
  it('標題是「登錄物件」，上方有連到物件列表的「返回不動產」', () => {
    expect(html).toContain('<h1 class="type-page-title">登錄物件</h1>');
    expect(html).toMatch(/<a[^>]*href="\/properties"[^>]*>(?:(?!<\/a>).)*返回不動產/);
  });

  it('頁面標題之後是連續的 h2 小標題：「基本資料」與「建號」，內容在同一張卡片', () => {
    const headings = [...html.matchAll(/<h([1-6])[^>]*>([^<]*)<\/h\1>/g)].map((m) => [m[1], m[2]]);
    expect(headings).toEqual([
      ['1', '登錄物件'],
      ['2', '基本資料'],
      ['2', '建號'],
    ]);
    expect(html.match(/class="ant-card /g)).toHaveLength(1);
  });

  it('欄位共 13 個：基本資料 6 個加建號區 7 個', () => {
    const labels = [...html.matchAll(/<label[^>]*title="([^"]+)"/g)].map((m) => m[1]);
    // 「附屬設備」是說明欄位，不是輸入欄位，不算在 13 個內
    expect(labels.filter((label) => label !== '附屬設備')).toEqual([
      '物件名稱',
      '完整地址',
      '型態',
      '坪數',
      '預設租金（元/月）',
      '備註',
      '縣市',
      '鄉鎮市區',
      '段小段',
      '建號',
      '分號',
      '緯度（選填）',
      '經度（選填）',
    ]);
  });

  it('附屬設備的說明原文保留，有「附屬設備」標籤，不放在 Tooltip，位置在備註之後、建號小標題之前', () => {
    expect(html).toContain(EQUIPMENT_AFTER_ESTABLISHED_NOTE);
    expect(html).toMatch(/<label[^>]*title="附屬設備"/);
    expect(html.indexOf('title="附屬設備"')).toBeLessThan(html.indexOf(EQUIPMENT_AFTER_ESTABLISHED_NOTE));
    expect(html).not.toContain('ant-tooltip');
    expect(html.indexOf('備註')).toBeLessThan(html.indexOf(EQUIPMENT_AFTER_ESTABLISHED_NOTE));
    expect(html.indexOf(EQUIPMENT_AFTER_ESTABLISHED_NOTE)).toBeLessThan(html.indexOf('>建號</h2>'));
  });

  it('只有一顆 primary：「送出登錄申請」，右側的「取消」是 default 並連回物件列表', () => {
    expect(html.match(/ant-btn-color-primary/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/ant-btn-color-primary[^>]*>(?:(?!<\/button>).)*送出登錄申請/);
    // antd 在兩個中文字的按鈕文字之間補一個空白，所以標記是「取 消」
    const cancelAt = html.lastIndexOf('取 消');
    expect(html.indexOf('送出登錄申請')).toBeLessThan(cancelAt);
    const cancel = html.match(/<a [^>]*>(?:(?!<\/a>).)*取 消<\/span><\/a>/);
    expect(cancel?.[0]).toContain('href="/properties"');
    expect(cancel?.[0]).toContain('ant-btn-default');
  });

  it('不是彈出視窗', () => {
    expect(html).not.toContain('ant-modal');
  });
});

describe('登錄物件頁沒有權限時', () => {
  // page.tsx 在沒有權限時回傳這個元件（標題與 page.tsx 相同）：頁首保留，空狀態只寫原因，沒有任何動作
  const denied = renderToStaticMarkup(createElement(NoAccess, { title: '登錄物件', description: '目前的身分沒有登錄物件的權限。請從左上角切換身分，或回到物件。' }));

  it('保留標題，沒有表單與按鈕', () => {
    expect(denied).toContain('<h1 class="type-page-title">登錄物件</h1>');
    expect(denied).toContain('沒有登錄物件的權限');
    expect(denied).not.toContain('<form');
    expect(denied).not.toContain('ant-btn');
  });
});
