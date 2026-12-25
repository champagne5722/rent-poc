'use client';

import { App as AntApp } from 'antd';
import Link from 'next/link';
import { usePathname, useSearchParams } from 'next/navigation';
import ReuiRoot from '@/components/reui/ReuiRoot';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
} from '@/components/reui/ui/breadcrumb';
import { Separator } from '@/components/reui/ui/separator';
import { SidebarInset, SidebarProvider } from '@/components/reui/ui/sidebar';
import { isAuthScreen } from '@/lib/auth/auth-screens';
import { DS_THEME_PARAM } from '@/lib/design-system/ds-theme';
import { usesOfficialShell } from '@/lib/design-system/official-shell';
import { adminMenuFor, resolveIdentityNavKey, resolvePersonalNavKey, resolveNavKey, resolveRegionName, shellFor, type AdminMenu, type AdminMenuKey } from '@/lib/nav';
import AdminSidebar from './shell/AdminSidebar';
import SidebarToggle from './shell/SidebarToggle';
import { useIdentities, useUnreadCount } from './shell/shell-data';
import styles from './AppShell.module.css';

// 殼層依路徑分派（MIL-94，MIL-121）：/owner 底下交給 src/app/owner/layout.tsx 掛 OwnerShell，
// /tenant 底下交給 src/app/tenant/layout.tsx 掛 TenantShell，因為這兩種身分要在 server 端讀；其他路徑用後台殼層。
// dsThemeCookie：設計系統展示站的尺寸主題 cookie（根 layout 在伺服器端讀，傳進來）。只用來判斷要不要讓出外框。
export default function AppShell({ children, dsThemeCookie }: { children: React.ReactNode; dsThemeCookie?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  // 登入頁與 demo 驗證碼頁還沒有登入身分，不套任何殼層（MIL-103）
  if (isAuthScreen(pathname)) return children;
  // 屋主端與承租人端的殼層由各自的 layout 掛（src/app/owner/layout.tsx、src/app/tenant/layout.tsx）
  if (shellFor(pathname) !== 'admin') return children;
  // 設計系統應用組合的 ReUI 版自己就是整頁的官方外框（shadcn/ui 的 sidebar-07，#1222），後台外框讓出位置。其他頁面不受影響
  // 但保留 message 與 notification 的容器：頁面裡呼叫 App.useApp() 的提示才顯示得出來
  if (usesOfficialShell(pathname, themeParam(searchParams), dsThemeCookie)) return <MessageHost>{children}</MessageHost>;
  return <AdminShell pathname={pathname}>{children}</AdminShell>;
}

/**
 * 殼層的 App：只提供 message 與 notification 的容器。頁面送出後換頁時，訊息不會跟著頁面卸載。
 * component 必須是有效的元素（component=false 在 cssVar 下會讓 antd 警告），所以用 div 並設 display: contents，不產生盒子。
 */
function MessageHost({ children }: { children: React.ReactNode }) {
  return (
    <AntApp component="div" className={styles.messageHost}>
      {children}
    </AntApp>
  );
}

/** 網址的主題參數：沒有是 undefined，重複時是陣列（resolveDsTheme 當成 linear）。 */
function themeParam(params: URLSearchParams | null): string | string[] | undefined {
  const all = params?.getAll(DS_THEME_PARAM) ?? [];
  return all.length === 0 ? undefined : all.length === 1 ? all[0] : all;
}

// 後台外框（Linear 式，shadcn 的 sidebar-08 block）：左側 inset 側欄，右側工作區浮在側欄上。
// 工作區頂端只有收合鈕與麵包屑，頁面標題由頁面自己的頁首負責（MIL-174）。帳號與身分切換在側欄頂端的組織選單，不在頂部列。
// 還沒改版的 antd 頁面照常放在工作區裡，外觀由同一組主題變數帶入（reui.css 與 legacy-antd-theme.yaml）。
// 捲動結構照 Linear 的量測（docs/ui/linear-parity.md）：視窗不捲動，外框固定一個視窗高；工作區卡片四邊永遠可見，
// 卡片頂端的頂部列不捲動，只有卡片內的內容區（styles.content）捲動。
function AdminShell({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const unread = useUnreadCount(pathname);
  const selected: AdminMenuKey | undefined = resolveNavKey(pathname) ?? resolveIdentityNavKey(pathname) ?? resolvePersonalNavKey(pathname) ?? undefined;

  // 執業主體與審核台的入口依目前身分顯示（MIL-109）。身分載入前不顯示，抓不到也不顯示。側欄頂端的身分切換用同一份資料
  const identities = useIdentities();
  const identityKind = identities.list?.current?.kind ?? null;

  // 側邊選單的項目、分段與順序由 adminMenuFor 決定：每天先看、資產、業務、設定（#877）。平台營運者只有審核台（MIL-191）
  const menu = adminMenuFor(identityKind);

  return (
    <ReuiRoot>
      <SidebarProvider className="h-svh overflow-hidden">
        <AdminSidebar menu={menu} selected={selected} unread={unread} identities={identities} />
        <SidebarInset className="min-h-0 min-w-0 overflow-hidden">
          <header className={`${styles.bar} flex h-12 shrink-0 items-center gap-2 px-4`}>
            <SidebarToggle className="-ml-1" />
            <div className={`${styles.barTrail} flex items-center gap-2`}>
              <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
              <ShellBreadcrumb pathname={pathname} menu={menu} selected={selected} />
            </div>
          </header>
          <div className={styles.content} data-scroll-region="workspace">
            <MessageHost>{children}</MessageHost>
          </div>
        </SidebarInset>
      </SidebarProvider>
    </ReuiRoot>
  );
}

/**
 * 麵包屑：二級以下的頁面顯示連回上層的選單名稱（#249 的區域名稱）。一級頁面不顯示：
 * 側欄的選中項目與頁首標題已經寫了同一個名稱，同一屏至多出現兩次（backoffice-ui 的名稱規則）。
 */
function ShellBreadcrumb({ pathname, menu, selected }: { pathname: string; menu: AdminMenu; selected: AdminMenuKey | undefined }) {
  const regionName = resolveRegionName(pathname);
  if (!regionName) return null;
  const entry = [...menu.top, ...menu.groups.flatMap((group) => group.items), ...menu.bottom].find((item) => item.key === selected);
  return (
    <Breadcrumb>
      <BreadcrumbList>
        <BreadcrumbItem>
          {entry ? (
            <BreadcrumbLink asChild>
              <Link href={entry.href}>{regionName}</Link>
            </BreadcrumbLink>
          ) : (
            <BreadcrumbPage>{regionName}</BreadcrumbPage>
          )}
        </BreadcrumbItem>
      </BreadcrumbList>
    </Breadcrumb>
  );
}
