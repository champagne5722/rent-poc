// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { App as AntApp } from 'antd';
import { describe, expect, it, vi } from 'vitest';
import type { OwnerSession } from '@/lib/owner-session';
import OwnerShell from './OwnerShell';

// 屋主端殼層（MIL-263 段一）：選單只有一項時不畫選單列，沒有屋主身分時也不畫。
// 專案沒有 DOM 測試環境，用 react-dom/server 輸出標記檢查。

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, replace: () => undefined, refresh: () => undefined }),
  usePathname: () => '/owner',
}));

const session: OwnerSession = { partyId: 'party-1', ownerOrgId: 'org-1', displayName: '王先生' };

const html = (owner: OwnerSession | null) =>
  renderToStaticMarkup(createElement(AntApp, null, createElement(OwnerShell, { session: owner, children: createElement('p', null, '頁面內容') })));

describe('OwnerShell 的選單列', () => {
  it('選單只有一項（資產總覽）：不畫選單列，品牌與頁面內容仍在', () => {
    const out = html(session);
    expect(out).not.toContain('aria-label="屋主端選單"');
    expect(out).not.toContain('<nav');
    expect(out).toContain('租房雲端管理平台');
    expect(out).toContain('頁面內容');
  });

  it('沒有屋主身分：不畫選單列，改顯示空狀態', () => {
    const out = html(null);
    expect(out).not.toContain('aria-label="屋主端選單"');
    expect(out).toContain('沒有屋主身分');
    expect(out).not.toContain('頁面內容');
  });
});
