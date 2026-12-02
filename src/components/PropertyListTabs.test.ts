// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { propertyGroup, registration } from '@/components/registration/registration-fixtures';
import { ARCHIVE_CONFIRM } from '@/lib/properties/archive-display';
import { PROPERTIES_EMPTY_TEXT, REGISTRATIONS_EMPTY_TEXT, type PropertiesTab } from '@/lib/properties/registration-display';
import type { PropertyGroup, Registration } from '@/lib/types';
import PropertyListTabs from './PropertyListTabs';

// 物件頁的兩個分頁（MIL-221 畫面段）：「物件」與「登錄申請」。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記來檢查畫面文字。antd 的分頁只畫選中的那一頁。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

function render(groups: PropertyGroup[], registrations: Registration[], initialTab: PropertiesTab = 'properties', canRegister = true): string {
  return renderToStaticMarkup(createElement(PropertyListTabs, { groups, registrations, vocabulary: [], initialTab, canRegister }));
}

describe('物件頁的兩個分頁', () => {
  it('兩個分頁：「物件」與「登錄申請」，後者帶筆數', () => {
    const html = render([], [registration('R1', 'under_review'), registration('R2', 'failed')]);
    expect(html).toContain('>物件<');
    expect(html).toContain('>登錄申請 2<');
  });

  it('預設停在「物件」分頁，網址的 tab 決定開哪一頁', () => {
    const registrations = [registration('R1', 'under_review', { name: '申請中的房子' })];
    const properties = render([propertyGroup('P1', 'property')], registrations, 'properties');
    expect(properties).toContain('物件 P1');
    expect(properties).not.toContain('申請中的房子');
    const applications = render([propertyGroup('P1', 'property')], registrations, 'registrations');
    expect(applications).toContain('申請中的房子');
    expect(applications).not.toContain('物件 P1');
  });

  it('頁首有登錄物件的按鈕，沒有建立委託管理合約的按鈕（委託管理合約從已接受的申請建立）', () => {
    const html = render([], []);
    // 頁首的入口是連到登錄頁的 primary 連結（#273）
    expect(html).toMatch(/<a[^>]*href="\/properties\/new"[^>]*>(?:(?!<\/a>).)*登錄物件/);
    expect(html).toContain('登錄物件');
    // 一級頁面的標題等於選單名稱（#249）
    expect(html).toContain('<h1 class="type-page-title">物件</h1>');
    expect(html).not.toContain('物件列表');
    expect(html).not.toContain('建立委託管理');
  });
});

describe('「物件」分頁', () => {
  it('沒有物件時，空狀態說明登錄申請通過核對後才會成為物件', () => {
    const html = render([], []);
    expect(html).toContain(PROPERTIES_EMPTY_TEXT);
    expect(html).not.toContain('查看登錄申請');
    // 空狀態的「登錄物件」是 default 連結，頁首那一顆才是 primary
    expect(html.match(/<a[^>]*href="\/properties\/new"/g)).toHaveLength(2);
    expect(html.match(/ant-btn-color-primary/g)).toHaveLength(1);
  });

  it('沒有物件但有申請時，空狀態多一個前往申請分頁的按鈕', () => {
    const html = render([], [registration('R1', 'under_review'), registration('R2', 'failed')]);
    expect(html).toContain('查看登錄申請（2）');
  });

  it('只列物件與所有權已變更：兩者各有標籤，用 stage 判斷，不用核對狀態', () => {
    const html = render([propertyGroup('P1', 'property'), propertyGroup('P2', 'ownership_changed')], []);
    expect(html).toContain('物件 P1');
    expect(html).toContain('物件 P2');
    expect(html).toContain('已成立');
    expect(html).toContain('所有權登記已變更');
    // 所有權已變更的物件，核對狀態仍是待核對：畫面不能顯示「待平台核對文件」
    expect(html).not.toContain('待平台核對文件');
    expect(html).not.toContain('尚未核對');
  });

  it('所有權已變更的那一筆唯讀，只留封存，沒有編輯與建立案件', () => {
    const html = render([propertyGroup('P2', 'ownership_changed')], []);
    expect(html).toContain('唯讀');
    expect(html).toContain('aria-label="封存物件 P2"');
    expect(html).not.toContain('>編輯<');
    expect(html).not.toContain('建立案件');
    expect(html).not.toContain('刪除');
  });

  it('一般的物件有編輯、封存與建立案件的入口，沒有刪除', () => {
    const html = render([propertyGroup('P1', 'property')], []);
    expect(html).toContain('編輯');
    expect(html).toContain('建立案件');
    expect(html).toContain('aria-label="封存物件 P1"');
    expect(html).not.toContain('刪除');
  });

  it('建立案件的入口只在租賃單位列，物件列沒有（#272）', () => {
    const html = render([propertyGroup('P1', 'property')], []);
    const split = html.indexOf('ant-table-expanded-row');
    expect(split).toBeGreaterThan(0);
    // 物件列在展開列之前，租賃單位列在展開列之內
    expect(html.slice(0, split)).not.toContain('建立案件');
    expect(html.slice(split)).toContain('建立案件');
    expect(html.match(/建立案件/g)).toHaveLength(1);
  });

  it('封存按鈕不用 danger 樣式', () => {
    const html = render([propertyGroup('P1', 'property'), propertyGroup('P2', 'ownership_changed')], []);
    for (const id of ['P1', 'P2']) {
      const button = html.match(new RegExp(`<button[^>]*aria-label="封存物件 ${id}"[^>]*>`))?.[0] ?? '';
      expect(button).not.toBe('');
      expect(button).not.toContain('dangerous');
    }
  });

  it('頁面已有頁籤，階段篩選用下拉選單，選中項帶筆數（MIL-279）', () => {
    const html = render([propertyGroup('P1', 'property'), propertyGroup('P2', 'ownership_changed')], []);
    expect(html).toContain('ant-select');
    expect(html).not.toContain('ant-segmented');
    // 下拉選單的選項在展開前不輸出，所以只看到選中的「全部」
    expect(html).toContain('全部 2');
  });
});

describe('列上操作的確認文字', () => {
  it('兩處共用同一組文字，說明封存的效果，沒有「刪除」', () => {
    expect(ARCHIVE_CONFIRM.title).toBe('確定封存此物件？');
    expect(ARCHIVE_CONFIRM.description).toContain('物件唯讀');
    expect(ARCHIVE_CONFIRM.description).toContain('已建立的案件與合約不會取消');
    expect(ARCHIVE_CONFIRM.ok).toBe('封存');
    expect(JSON.stringify(ARCHIVE_CONFIRM)).not.toContain('刪除');
  });
});

describe('「登錄申請」分頁', () => {
  it('沒有申請時，空狀態說明申請通過核對後才會成為物件', () => {
    const html = render([propertyGroup('P1', 'property')], [], 'registrations');
    expect(html).toContain(REGISTRATIONS_EMPTY_TEXT);
  });

  it('申請列表不出現所有權已變更，也不出現建立案件的入口', () => {
    const html = render([propertyGroup('P2', 'ownership_changed')], [registration('R1', 'awaiting_transcript')], 'registrations');
    expect(html).not.toContain('所有權登記已變更');
    expect(html).not.toContain('建立案件');
    expect(html).toContain('待交謄本');
  });
});

describe('沒有登錄物件的權限（唯讀成員，#288）', () => {
  it('頁首沒有「登錄物件」，也沒有任何主要按鈕，列表照常顯示', () => {
    const html = render([propertyGroup('P1', 'property')], [], 'properties', false);
    expect(html).toContain('物件 P1');
    expect(html).not.toContain('/properties/new');
    expect(html).not.toMatch(/>登錄物件</);
    expect(html).not.toContain('ant-btn-color-primary');
  });

  it('「物件」分頁的空狀態只留說明，沒有登錄物件', () => {
    const html = render([], [], 'properties', false);
    expect(html).toContain(PROPERTIES_EMPTY_TEXT);
    expect(html).not.toContain('/properties/new');
  });

  it('沒有物件但有登錄申請時，空狀態仍可前往登錄申請分頁，沒有登錄物件', () => {
    const html = render([], [registration('R1', 'under_review')], 'properties', false);
    expect(html).toContain('查看登錄申請（1）');
    expect(html).not.toContain('/properties/new');
  });

  it('「登錄申請」分頁的空狀態只留說明，沒有登錄物件', () => {
    const html = render([], [], 'registrations', false);
    expect(html).toContain(REGISTRATIONS_EMPTY_TEXT);
    expect(html).not.toContain('/properties/new');
  });
});
