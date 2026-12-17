// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { propertyGroup } from '@/components/registration/registration-fixtures';
import { ARCHIVE_CONFIRM } from '@/lib/properties/archive-display';
import { SOURCE_LOCKED_NOTE } from '@/lib/properties/source-display';
import type { PropertyGroup, PropertySource } from '@/lib/types';
import PropertyPeek from './PropertyPeek';

// 物件列表的側邊詳情（#832 起，舊版列表的操作都在這裡）：物件的屬性、租賃單位，與每個單位的編輯、封存、建立案件、來源申請。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查畫面文字。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/properties',
}));

const REQUEST_ID = '01JD3X7Z5K8M2N4P6Q8R0S2T4V';
const MANAGEMENT: PropertySource = { request_id: REQUEST_ID, kind: 'management' };
const MASTER_LEASE: PropertySource = { request_id: REQUEST_ID, kind: 'master_lease' };

const sourced = (id: string, source: PropertySource | null): PropertyGroup => {
  const group = propertyGroup(id, 'property');
  return { ...group, source, units: group.units.map((unit) => ({ ...unit, source })) };
};

const render = (group: PropertyGroup, showArchived = false) =>
  renderToStaticMarkup(createElement(PropertyPeek, { group, showArchived, onEdit: () => undefined, onChanged: () => undefined }));

describe('一般的物件', () => {
  it('每個租賃單位有編輯、封存與建立案件，沒有刪除', () => {
    const html = render(propertyGroup('P1', 'property'));
    expect(html).toContain('aria-label="編輯物件 P1"');
    expect(html).toContain('<span>封 存</span>');
    expect(html).toContain('aria-label="為物件 P1建立案件"');
    expect(html).not.toContain('刪除');
  });

  it('封存按鈕不用 danger 樣式', () => {
    const button = render(propertyGroup('P1', 'property')).match(/<button[^>]*><span>封 存<\/span><\/button>/)?.[0] ?? '';
    expect(button).not.toBe('');
    expect(button).not.toContain('dangerous');
  });

  it('封存的確認文字說明效果，沒有「刪除」', () => {
    expect(ARCHIVE_CONFIRM.description).toContain('物件唯讀');
    expect(JSON.stringify(ARCHIVE_CONFIRM)).not.toContain('刪除');
  });
});

describe('所有權已變更的物件', () => {
  it('唯讀，只留封存：沒有編輯與建立案件', () => {
    const html = render(propertyGroup('P2', 'ownership_changed'));
    expect(html).toContain('所有權登記已變更');
    expect(html).toContain('<span>封 存</span>');
    expect(html).not.toContain('編輯');
    expect(html).not.toContain('建立案件');
    // 核對狀態仍是待核對：畫面不能顯示
    expect(html).not.toContain('待平台核對文件');
  });
});

describe('有來源申請的物件', () => {
  it('物件與每個租賃單位都有來源連結，連到申請；不寫屋主', () => {
    const html = render(sourced('P1', MANAGEMENT));
    expect([...html.matchAll(/來自委託管理申請/g)].length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(`href="/requests/${REQUEST_ID}"`);
    const links = [...html.matchAll(/<a[^>]*href="\/requests\/[^"]+"[^>]*>([^<]*)<\/a>/g)].map((m) => m[1]);
    expect(links.length).toBeGreaterThanOrEqual(2);
    for (const text of links) expect(text).not.toContain('屋主');
  });

  it('自己登錄的物件，物件顯示「自己登錄」，單位沒有來源連結', () => {
    const html = render(propertyGroup('P1', 'property'));
    expect(html).toContain('自己登錄');
    expect(html).not.toContain('/requests/');
  });

  it('有來源的租賃單位：不顯示編輯與封存，旁邊寫原因', () => {
    const html = render(sourced('P1', MANAGEMENT));
    expect(html).toContain(SOURCE_LOCKED_NOTE);
    expect(html).not.toContain('aria-label="編輯物件 P1"');
    expect(html).not.toContain('<span>封 存</span>');
  });

  it('包租申請的物件仍可建立案件，管理申請的物件也可以', () => {
    expect(render(sourced('P1', MASTER_LEASE))).toContain('aria-label="為物件 P1建立案件"');
    expect(render(sourced('P1', MANAGEMENT))).toContain('aria-label="為物件 P1建立案件"');
  });
});

describe('已封存的租賃單位', () => {
  const archived = (): PropertyGroup => {
    const group = propertyGroup('P1', 'property');
    return { ...group, units: group.units.map((unit) => ({ ...unit, archived_at: '2026-12-01T00:00:00.000Z' })) };
  };

  it('預設不列出；打開「顯示已封存」後列出，標「已封存，唯讀」，沒有任何操作', () => {
    expect(render(archived())).not.toContain('物件 P1</a>');
    const html = render(archived(), true);
    expect(html).toContain('已封存，唯讀');
    expect(html).not.toContain('aria-label="編輯物件 P1"');
    expect(html).not.toContain('<span>封 存</span>');
  });
});
