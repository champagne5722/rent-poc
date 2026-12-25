// @vitest-environment node
import { createElement, type ComponentType, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { OwnerSession } from '@/lib/owner-session';
import OwnerShell from './OwnerShell';

// 屋主端殼層（MIL-263 段一、MIL-268）：有屋主身分時畫五項選單，沒有屋主身分時不畫。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/owner',
}));

const session: OwnerSession = { partyId: 'party-1', ownerOrgId: 'org-1', displayName: '王先生' };

// children 在 OwnerShell 的型別是必填的 prop，createElement 的第三個引數傳不進去，所以轉成 children 可省略的型別
const Shell = OwnerShell as ComponentType<{ session: OwnerSession | null; children?: ReactNode }>;

const html = (owner: OwnerSession | null) =>
  renderToStaticMarkup(createElement(AntApp, null, createElement(Shell, { session: owner }, createElement('p', null, '頁面內容'))));

describe('OwnerShell 的選單列', () => {
  it('有屋主身分：畫選單列，依序是資產總覽、物件、案件、申請、通知，連到對應的頁面', () => {
    const out = html(session);
    expect(out).toContain('aria-label="屋主端選單"');
    const links = [...out.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[2], m[1]]);
    expect(links.filter(([label]) => label !== '不動產資產管理平台')).toEqual(
      expect.arrayContaining([
        ['資產總覽', '/owner'],
        ['不動產', '/properties'],
        ['案件', '/cases'],
        ['申請', '/requests'],
        ['通知', '/notifications'],
      ]),
    );
    // 平台名稱含「不動產」，比選單順序時先拿掉
    const nav = out.replace('不動產資產管理平台', '');
    expect(nav.indexOf('資產總覽')).toBeLessThan(nav.indexOf('不動產'));
    expect(nav.indexOf('不動產')).toBeLessThan(nav.indexOf('案件'));
    expect(nav.indexOf('案件')).toBeLessThan(nav.indexOf('申請'));
    expect(nav.indexOf('申請')).toBeLessThan(nav.indexOf('通知'));
    expect(out).toContain('不動產資產管理平台');
    expect(out).toContain('頁面內容');
  });

  it('屋主端上方列的「成員」按鈕不變，仍連到 /settings/members', () => {
    const out = html(session);
    expect(out).toMatch(/href="\/settings\/members"/);
    expect(out).toContain('成員');
  });

  it('沒有屋主身分：不畫選單列，改顯示空狀態', () => {
    const out = html(null);
    expect(out).not.toContain('aria-label="屋主端選單"');
    expect(out).toContain('沒有屋主身分');
    expect(out).not.toContain('頁面內容');
  });
});
