import type { AppSidebarData } from '@/components/reui/blocks/sidebar-07/app-sidebar';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import { BRAND_NAME } from '@/lib/brand-name';
import { adminMenuFor, resolveIdentityNavKey, resolveNavKey, resolvePersonalNavKey } from '@/lib/nav';
import { NAV_GROUP_LABEL, NAV_LABEL } from '@/lib/nav/labels';

// 正式頁的官方外框（#1392，docs/agents/ui.md 的「正式頁登記使用官方外框」）：側欄與麵包屑第一層用真實的選單與登入身分。
// 選單與目前這一頁的判斷和後台外框（components/AppShell.tsx）同一個來源：adminMenuFor 與 resolveNavKey。
// 原型與展示站的外框用示範內容（demo-shell.ts），這裡不用。

export interface OfficialSidebarInput {
  pathname: string;
  /** 目前的身分（/api/auth/identities 的 current）；還沒讀到是 null。 */
  identity: { kind: string; label: string } | null;
  /** 登入者的名稱與組織（/api/auth/me）；還沒讀到是 null。 */
  account: { displayName: string | null; orgName: string | null };
  actions?: AccountActions;
}

/** 側欄的資料與麵包屑的第一層。 */
export function officialSidebar({ pathname, identity, account, actions }: OfficialSidebarInput): { sidebar: AppSidebarData; home: { label: string; href: string } } {
  const menu = adminMenuFor(identity?.kind ?? null);
  const homeEntry = menu.top.find((item) => item.href === '/');
  return {
    sidebar: {
      // 和後台側欄相同：組織名稱是目前身分的名稱，還沒讀到時是產品名稱
      org: identity?.label ?? BRAND_NAME,
      product: BRAND_NAME,
      menu: {
        // 頂部那一段沒有標題（lib/nav.ts 的 AdminMenu.top），其他群組照真實的標題
        groups: [{ title: '', items: menu.top }, ...menu.groups],
        settings: menu.bottom,
      },
      settingsLabel: NAV_GROUP_LABEL.settings,
      selected: resolveNavKey(pathname) ?? resolveIdentityNavKey(pathname) ?? resolvePersonalNavKey(pathname) ?? '',
      user: { name: account.displayName ?? '', org: account.orgName ?? '' },
      account: actions,
    },
    home: { label: homeEntry?.label ?? NAV_LABEL.workbench, href: '/' },
  };
}
