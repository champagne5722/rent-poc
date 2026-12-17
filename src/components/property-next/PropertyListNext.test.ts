// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { propertyGroup } from '@/components/registration/registration-fixtures';
import { PROPERTIES_EMPTY_TEXT, REGISTRATIONS_TAB_HREF } from '@/lib/properties/registration-display';
import type { PropertyGroup } from '@/lib/types';
import PropertyListNext from './PropertyListNext';

// 物件列表（#832 起是唯一的版本）的頁首與空狀態。專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。
// 列上與側邊詳情的操作在 PropertyPeek.test.ts。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

const render = (groups: PropertyGroup[], registrationCount = 0, canRegister = true) =>
  renderToStaticMarkup(createElement(PropertyListNext, { groups, registrationCount, vocabulary: [], canRegister }));

describe('物件列表的頁首', () => {
  it('標題是選單名稱，沒有「回到舊版」', () => {
    const html = render([propertyGroup('P1', 'property')]);
    expect(html).toContain('>物件</h1>');
    expect(html).not.toContain('回到舊版');
  });

  it('登錄申請的連結帶筆數，連到登錄申請頁', () => {
    const html = render([propertyGroup('P1', 'property')], 3);
    expect(html).toMatch(new RegExp(`<a[^>]*href="${REGISTRATIONS_TAB_HREF.replace('?', '\\?')}"[^>]*>登錄申請<span[^>]*>3</span>`));
  });

  it('有權限時頁首有「登錄物件」，沒有權限時整頁都沒有', () => {
    expect(render([propertyGroup('P1', 'property')])).toMatch(/<a[^>]*href="\/properties\/new"[^>]*>(?:(?!<\/a>).)*登錄物件/);
    expect(render([propertyGroup('P1', 'property')], 0, false)).not.toContain('/properties/new');
  });
});

describe('沒有物件時的空狀態', () => {
  it('說明登錄申請通過核對後才會成為物件；有申請時多一個前往申請頁的連結', () => {
    const html = render([], 2);
    expect(html).toContain(PROPERTIES_EMPTY_TEXT);
    expect(html).toContain('查看登錄申請（2）');
  });

  it('沒有登錄物件的權限、也沒有申請時，只留說明', () => {
    const html = render([], 0, false);
    expect(html).toContain(PROPERTIES_EMPTY_TEXT);
    expect(html).not.toContain('/properties/new');
    expect(html).not.toContain('查看登錄申請');
  });
});
