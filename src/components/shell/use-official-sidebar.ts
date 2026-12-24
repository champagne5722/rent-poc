'use client';

import { usePathname } from 'next/navigation';
import type { IdentitySwitcherData } from '@/components/reui/blocks/sidebar-07/team-switcher';
import { officialSidebar } from '@/lib/design-system/official-sidebar';
import { NAV_ITEMS } from '@/lib/nav';
import { identityOptionLabel, logout, sameIdentity, useAccountName, useIdentities, type IdentityItem, type IdentityList } from './shell-data';

// 正式頁的官方外框要的側欄資料（#1392，docs/agents/ui.md 的「正式頁登記使用官方外框」）：
// 身分、身分的切換與登入者名稱和後台外框（AppShell、AdminSidebar）讀同一份（shell-data.ts），選單由 officialSidebar 組。
// 讀到之前是只有共用項目的選單與空的名稱，和後台外框相同。

const ACTIONS = { notificationsHref: NAV_ITEMS.find((item) => item.key === 'notifications')?.href, onLogout: logout };

/** 側欄最上面那一格的身分切換。名稱與切換動作和後台外框（AdminSidebar 的 OrganizationMenu）相同；只有一種身分或還沒讀到時沒有切換。 */
export function identitySwitcher(list: IdentityList | null, switching: boolean, choose: (item: IdentityItem) => unknown): IdentitySwitcherData | undefined {
  if (!list || list.options.length < 2) return undefined;
  // key 用身分本身（種類加組織），不用清單的位置：選單打開時清單重讀，也不會選到別的身分
  const keyOf = (item: IdentityItem) => `${item.kind}-${item.orgId ?? ''}`;
  return {
    busy: switching,
    options: list.options.map((item) => ({ key: keyOf(item), label: identityOptionLabel(item), current: sameIdentity(item, list.current) })),
    onSelect: (key) => {
      const item = list.options.find((option) => keyOf(option) === key);
      if (item) void choose(item);
    },
  };
}

export function useOfficialSidebar() {
  const pathname = usePathname() ?? '';
  const { list, switching, choose } = useIdentities();
  const { displayName, orgName } = useAccountName();
  const { sidebar, home } = officialSidebar({ pathname, identity: list?.current ?? null, account: { displayName, orgName }, actions: ACTIONS });
  return { sidebar: { ...sidebar, identities: identitySwitcher(list, switching, choose) }, home };
}
