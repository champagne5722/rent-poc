import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import { BRAND_NAME } from '@/lib/brand-name';
import { PROTOTYPE_MARK } from '@/lib/design-system/prototype-cases';
import CaseListPage from './CaseListPage';
import { CASE_ROWS } from '@/lib/case-list/test-fixtures';

// 正式的案件列表（#1392）：沿用認可的原型的畫面元件（DashboardListTemplate、官方外框），內容是真實的列。
// 和原型的差別只有三件（ADR-0119 決議 8）：沒有「原型，假資料」標示、沒有切換狀況的按鈕、內容是真實資料。
// 搜尋、篩選與排序的行為在 lib/case-list/tables.test.ts；點擊與對話框在 e2e/flows/case-list-official.e2e.ts。

vi.mock('next/navigation', async (orig) => ({
  ...(await orig<typeof import('next/navigation')>()),
  usePathname: () => '/cases',
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
}));

// 身分：預設只有一種（沒有切換）；identities.list 換掉時是有兩種身分的帳號
const identities = vi.hoisted(() => ({ list: null as null | { current: { kind: 'practice' | 'owner'; label: string; orgId: string }; options: { kind: 'practice' | 'owner'; label: string; orgId: string }[] } }));
vi.mock('@/components/shell/shell-data', async (orig) => ({
  ...(await orig<typeof import('@/components/shell/shell-data')>()),
  useIdentities: () => ({ list: identities.list, switching: false, choose: async () => undefined }),
}));

const html = (props: Parameters<typeof CaseListPage>[0]) => renderToStaticMarkup(createElement(CaseListPage, props));

describe('正式的案件列表', () => {
  it('官方外框與列表版型；標題、說明與檢視分頁照原型', () => {
    const out = html({ rows: CASE_ROWS, canCreate: true });
    expect(out).toContain('data-official=""');
    expect(out).toContain('data-template="list"');
    expect(out).toMatch(/<h1[^>]*>案件<\/h1>/);
    expect(out).toContain('每件案件進行到哪一步，被什麼擋住，在這裡一次看完。');
    for (const view of ['進行中', '全部', '已結束']) expect(out).toContain(view);
  });

  it('沒有「原型，假資料」標示與切換狀況的按鈕', () => {
    const out = html({ rows: CASE_ROWS, canCreate: true });
    expect(out).not.toContain(PROTOTYPE_MARK.title);
    expect(out).not.toContain('data-slot="prototype-banner"');
    expect(out).not.toContain('切換要看的狀況');
  });

  it('表格的欄位照原型；每一列連到案件詳情，不連到原型', () => {
    const out = html({ rows: CASE_ROWS, canCreate: true });
    for (const label of ['物件', '案件種類', '狀態', '步驟', '到簽約的進度']) expect(out).toContain(`>${label}<`);
    expect(out).toContain('href="/cases/C-SIGNING"');
    expect(out).not.toContain('/settings/design-system/prototypes');
  });

  it('側欄是真實的選單：案件反白，沒有展示站的示範公司；麵包屑第一層是我的待辦', () => {
    const out = html({ rows: CASE_ROWS, canCreate: true });
    expect(out).toMatch(/href="\/cases"[^>]*data-active="true"|data-active="true"[^>]*href="\/cases"/);
    expect(out).not.toContain('安心租賃管理');
    expect(out).toMatch(/<a[^>]*href="\/"[^>]*>我的待辦<\/a>/);
  });

  it('工具列右端有「新增案件」；唯讀成員不顯示（#1249）', () => {
    expect(html({ rows: CASE_ROWS, canCreate: true })).toMatch(/<button[^>]*>新增案件<\/button>/);
    expect(html({ rows: CASE_ROWS, canCreate: false })).not.toMatch(/<button[^>]*>新增案件<\/button>/);
  });

  it('沒有資料：寫原因與下一步', () => {
    expect(html({ rows: [], canCreate: true })).toContain('沒有進行中的案件。按「新增案件」建立第一件。');
  });

  it('載入中：骨架列，標題照常', () => {
    const out = html({ status: 'loading' });
    expect(out).toContain('aria-busy="true"');
    expect(out).toMatch(/<h1[^>]*>案件<\/h1>/);
  });

  it('載入失敗：寫原因並能重新載入', () => {
    const out = html({ status: 'error' });
    expect(out).toContain('案件讀取失敗。請重新載入，仍然讀不到時請聯絡管理員。');
    expect(out).toMatch(/<a[^>]*href="\/cases"[^>]*>重新載入<\/a>/);
  });

  it('沒有權限：不顯示任何案件，寫出原因與去處（左上角的身分切換，和原型相同）', () => {
    const out = html({ forbidden: true });
    expect(out).toContain('目前的身分沒有查看案件的權限。請從左上角切換身分。');
    expect(out).not.toContain('我的待辦」，從左上角');
    expect(out).not.toContain('href="/cases/');
  });

  it('有兩種以上身分：側欄最上面那一格是切換身分的選單，名稱是目前的身分', () => {
    const practice = { kind: 'practice' as const, label: '甲管理公司', orgId: 'org-1' };
    identities.list = { current: practice, options: [practice, { kind: 'owner', label: '王小明', orgId: 'org-2' }] };
    try {
      const header = html({ rows: CASE_ROWS, canCreate: true }).split('data-slot="sidebar-header"')[1].split('data-slot="sidebar-content"')[0];
      // 名稱含按鈕上看得到的兩行字（身分與產品名稱），再加上用途
      const trigger = header.match(/<button[^>]*data-slot="dropdown-menu-trigger"[^>]*>/)?.[0] ?? '';
      expect(trigger).toMatch(new RegExp(`aria-label="甲管理公司，${BRAND_NAME}，切換身分"`));
      expect(header).not.toContain('href="/"');
    } finally {
      identities.list = null;
    }
  });

  it('只有一種身分：最上面那一格照原型是回首頁的連結，沒有切換', () => {
    const header = html({ rows: CASE_ROWS, canCreate: true }).split('data-slot="sidebar-header"')[1].split('data-slot="sidebar-content"')[0];
    expect(header).toContain('href="/"');
    expect(header).not.toContain('切換身分');
  });
});
