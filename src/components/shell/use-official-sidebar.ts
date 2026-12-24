'use client';

import { usePathname } from 'next/navigation';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import { NAV_ITEMS } from '@/lib/nav';
import { logout, useAccountName, useIdentities } from './shell-data';

// 正式頁的官方外框要的側欄資料（#1392，docs/agents/ui.md 的「正式頁登記使用官方外框」）：
// 身分與登入者名稱和後台外框（AppShell、AdminSidebar）讀同一份（shell-data.ts），選單由 officialSidebar 組。
// 讀到之前是只有共用項目的選單與空的名稱，和後台外框相同。

const ACTIONS = { notificationsHref: NAV_ITEMS.find((item) => item.key === 'notifications')?.href, onLogout: logout };

export function useOfficialSidebar() {
  const pathname = usePathname() ?? '';
  const { list } = useIdentities();
  const { displayName, orgName } = useAccountName();
  return officialSidebar({ pathname, identity: list?.current ?? null, account: { displayName, orgName }, actions: ACTIONS });
}
