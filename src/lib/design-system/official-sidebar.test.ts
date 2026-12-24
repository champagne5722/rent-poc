import { describe, expect, it } from 'vitest';
import { adminMenuFor } from '@/lib/nav';
import { officialSidebar } from './official-sidebar';

// 正式頁的官方外框（#1392）：側欄與麵包屑第一層用真實的選單與登入身分，不用展示站的示範內容（ADR-0119 決議 8）。
// 選單和後台外框（AppShell）同一個來源 adminMenuFor。

const practice = { kind: 'practice' as const, label: '甲管理公司', orgId: 'org-1' };

describe('正式頁的官方外框', () => {
  it('選單是這個身分的真實選單：第一組沒有標題（和後台側欄相同），其他群組照真實的標題', () => {
    const { sidebar } = officialSidebar({ pathname: '/cases', identity: practice, account: { displayName: '陳建宏', orgName: '甲管理公司' } });
    const menu = adminMenuFor('practice');
    expect(sidebar.menu.groups[0]).toEqual({ title: '', items: menu.top });
    expect(sidebar.menu.groups.slice(1)).toEqual(menu.groups);
    expect(sidebar.menu.settings).toEqual(menu.bottom);
    expect(sidebar.menu.groups.map((g) => g.title)).not.toContain('首頁');
  });

  it('目前這一頁反白；組織與使用者是登入的身分，不是示範的公司與人', () => {
    const { sidebar } = officialSidebar({ pathname: '/cases', identity: practice, account: { displayName: '陳建宏', orgName: '甲管理公司' } });
    expect(sidebar.selected).toBe('cases');
    expect(sidebar.org).toBe('甲管理公司');
    expect(sidebar.user).toEqual({ name: '陳建宏', org: '甲管理公司' });
  });

  it('麵包屑第一層是真實選單裡首頁那一項（我的待辦），不是寫死的「首頁」', () => {
    const { home } = officialSidebar({ pathname: '/cases', identity: practice, account: { displayName: '陳建宏', orgName: null } });
    expect(home).toEqual({ label: '我的待辦', href: '/' });
  });

  it('身分還沒讀到時：只有共用的選單項目，名稱是空的，不顯示示範內容', () => {
    const { sidebar } = officialSidebar({ pathname: '/cases', identity: null, account: { displayName: null, orgName: null } });
    expect(sidebar.menu.groups[0].items).toEqual(adminMenuFor(null).top);
    expect(sidebar.user).toEqual({ name: '', org: '' });
    expect(sidebar.org).not.toBe('安心租賃管理');
  });
});
