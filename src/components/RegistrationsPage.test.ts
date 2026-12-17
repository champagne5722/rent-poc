// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { registration } from '@/components/registration/registration-fixtures';
import { REGISTRATIONS_EMPTY_TEXT } from '@/lib/properties/registration-display';
import type { Registration } from '@/lib/types';
import RegistrationsPage from './RegistrationsPage';

// 登錄申請頁（#832）：網址 /properties?tab=registrations。物件列表改成新版後，申請沒有自己的分頁，由這一頁承接。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

const render = (registrations: Registration[], canRegister = true) => renderToStaticMarkup(createElement(RegistrationsPage, { registrations, canRegister }));

describe('登錄申請頁', () => {
  it('頁首有回到物件列表的連結，標題是「登錄申請」', () => {
    const html = render([]);
    expect(html).toMatch(/<a[^>]*href="\/properties"[^>]*>(?:(?!<\/a>).)*返回不動產/);
    expect(html).toContain('<h1 class="type-page-title">登錄申請</h1>');
  });

  it('有權限時頁首有「登錄物件」，連到登錄頁，是唯一的主要按鈕', () => {
    const html = render([registration('R1', 'under_review')]);
    expect(html).toMatch(/<a[^>]*href="\/properties\/new"[^>]*>(?:(?!<\/a>).)*登錄物件/);
    expect(html.match(/ant-btn-color-primary/g)).toHaveLength(1);
  });

  it('沒有登錄物件的權限時，沒有任何「登錄物件」入口，申請照常列出', () => {
    const html = render([registration('R1', 'under_review', { name: '申請中的房子' })], false);
    expect(html).toContain('申請中的房子');
    expect(html).not.toContain('/properties/new');
    expect(html).not.toContain('ant-btn-color-primary');
  });

  it('列出每一份申請，連到申請詳情', () => {
    const html = render([registration('R1', 'awaiting_transcript'), registration('R2', 'failed')]);
    expect(html).toContain('href="/registrations/R1"');
    expect(html).toContain('href="/registrations/R2"');
  });

  it('沒有申請時顯示空狀態說明', () => {
    expect(render([])).toContain(REGISTRATIONS_EMPTY_TEXT);
  });
});
