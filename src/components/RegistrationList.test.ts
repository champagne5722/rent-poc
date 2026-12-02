// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { NO_KEY_ANCHOR, registration } from '@/components/registration/registration-fixtures';
import { REGISTRATIONS_EMPTY_TEXT } from '@/lib/properties/registration-display';
import type { Registration } from '@/lib/types';
import RegistrationList from './RegistrationList';

// 物件頁「登錄申請」分頁的列表（MIL-221 畫面段）。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

function render(registrations: Registration[], canRegister = true): string {
  return renderToStaticMarkup(createElement(RegistrationList, { registrations, canRegister }));
}

describe('登錄申請列表', () => {
  it('每份申請一列：名稱、地址、建號、子狀態與連到詳情頁的連結', () => {
    const html = render([registration('R1', 'awaiting_transcript', { name: '大安區溫馨兩房' })]);
    expect(html).toContain('大安區溫馨兩房');
    expect(html).toContain('台北市大安區和平東路二段 100 號 3 樓');
    expect(html).toContain('建號 01234-000');
    expect(html).toContain('待交謄本');
    expect(html).toContain('href="/registrations/R1"');
  });

  it('三種子狀態各有自己的標籤與下一步', () => {
    const html = render([registration('R1', 'awaiting_transcript'), registration('R2', 'under_review'), registration('R3', 'failed')]);
    for (const text of ['待交謄本', '平台核對中', '未通過', '上傳謄本', '等平台核對', '修正後重新送出謄本']) {
      expect(html).toContain(text);
    }
  });

  it('沒有建號的申請，下一步是補上建號', () => {
    const html = render([registration('R1', 'awaiting_transcript', { anchor: NO_KEY_ANCHOR })]);
    expect(html).toContain('補上建號');
    expect(html).toContain('尚未填建號');
  });

  it('被個案擋住的申請與一般的平台核對中，除了 ID 與名稱，標記逐字相同', () => {
    // 被個案擋住的申請，節點仍是待驗證，子狀態與一般的核對中相同（stage.ts）。畫面只讀 step，所以兩者沒有差別
    const normal = render([registration('R1', 'under_review', { name: '同一個名稱' })]);
    const held = render([registration('R2', 'under_review', { name: '同一個名稱' })]);
    expect(held.replaceAll('R2', 'R1')).toBe(normal);
  });

  it('登錄申請沒有封存與刪除的動作（MIL-233）', () => {
    const html = render([registration('R1', 'awaiting_transcript'), registration('R2', 'under_review'), registration('R3', 'failed')]);
    expect(html).not.toContain('封存');
    expect(html).not.toContain('刪除');
  });

  it('沒有申請時，顯示空狀態說明與登錄物件的按鈕', () => {
    const html = render([]);
    expect(html).toContain(REGISTRATIONS_EMPTY_TEXT);
    // 空狀態的動作是連到登錄頁的 default 連結（#273），不是 primary
    expect(html).toMatch(/<a[^>]*href="\/properties\/new"[^>]*>(?:(?!<\/a>).)*登錄物件/);
    expect(html).not.toContain('ant-btn-color-primary');
  });

  it('說明文字不出現別人的資料帶來的字，也不用「撤回」', () => {
    const html = render([registration('R1', 'under_review')]);
    expect(html).not.toMatch(/已有人|重複|撞號|個案|撤回/);
  });

  it('列上的查看連結寫出對象', () => {
    const html = render([registration('R1', 'under_review', { name: '大安區溫馨兩房' })]);
    expect(html).toContain('aria-label="查看大安區溫馨兩房"');
  });
});

describe('登錄申請列表的登錄入口（#288）', () => {
  it('有登錄物件的權限時，空狀態有「登錄物件」連結', () => {
    const html = render([], true);
    expect(html).toContain(REGISTRATIONS_EMPTY_TEXT);
    expect(html).toContain('href="/properties/new"');
  });

  it('沒有登錄物件的權限時，空狀態只留說明，沒有任何動作', () => {
    const html = render([], false);
    expect(html).toContain(REGISTRATIONS_EMPTY_TEXT);
    expect(html).not.toContain('/properties/new');
    expect(html).not.toMatch(/>登錄物件</);
  });
});
