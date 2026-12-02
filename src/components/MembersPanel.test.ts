// @vitest-environment node
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';
import MembersPanel from './MembersPanel';

vi.mock('next/navigation', () => ({
  useRouter: () => ({ push: () => undefined, refresh: () => undefined, replace: () => undefined }),
  usePathname: () => '/settings/members',
}));

// 邀請成員卡片：管理員才看得到。加入組織的條件原文放在 email 欄位旁，不放卡片標題下。
describe('MembersPanel：邀請成員', () => {
  const render = (role: 'admin' | 'staff') => renderToStaticMarkup(createElement(MembersPanel, { members: [], invitations: [], me: { userId: 'U1', role } }));

  it('管理員：加入組織的說明原文在 email 欄位旁', () => {
    const html = render('admin');
    expect(html).toContain('對方用這個 email 登入後，就會加入這個組織。');
    expect(html.indexOf('對方用這個 email 登入後')).toBeGreaterThan(html.indexOf('name@example.com'));
  });

  it('不是管理員：沒有邀請成員的卡片', () => {
    expect(render('staff')).not.toContain('邀請成員');
  });
});
