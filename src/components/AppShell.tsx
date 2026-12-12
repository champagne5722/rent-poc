'use client';

import { useEffect, useState } from 'react';
import { App as AntApp } from 'antd';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import ReuiRoot from '@/components/reui/ReuiRoot';
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
} from '@/components/reui/ui/breadcrumb';
import { Separator } from '@/components/reui/ui/separator';
import { SidebarInset, SidebarProvider, SidebarTrigger } from '@/components/reui/ui/sidebar';
import { isAuthScreen } from '@/lib/auth/auth-screens';
import { adminMenuFor, resolveIdentityNavKey, resolvePersonalNavKey, resolveNavKey, resolveRegionName, shellFor, type AdminMenu, type AdminMenuKey } from '@/lib/nav';
import AdminSidebar from './shell/AdminSidebar';
import { useUnreadCount } from './shell/shell-data';
import styles from './AppShell.module.css';

// 殼層依路徑分派（MIL-94，MIL-121）：/owner 底下交給 src/app/owner/layout.tsx 掛 OwnerShell，
// /tenant 底下交給 src/app/tenant/layout.tsx 掛 TenantShell，因為這兩種身分要在 server 端讀；其他路徑用後台殼層。
export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  // 登入頁與 demo 驗證碼頁還沒有登入身分，不套任何殼層（MIL-103）
  if (isAuthScreen(pathname)) return children;
  // 屋主端與承租人端的殼層由各自的 layout 掛（src/app/owner/layout.tsx、src/app/tenant/layout.tsx）
  if (shellFor(pathname) !== 'admin') return children;
  return <AdminShell pathname={pathname}>{children}</AdminShell>;
}

// 後台外框（Linear 式，shadcn 的 sidebar-08 block）：左側 inset 側欄，右側工作區浮在側欄上。
// 工作區頂端只有收合鈕與麵包屑，頁面標題由頁面自己的頁首負責（MIL-174）。帳號與身分切換在側欄的底部與頂端，不在頂部列。
// 還沒改版的 antd 頁面照常放在工作區裡，外觀由同一組主題變數帶入（reui.css 與 DESIGN.md）。
function AdminShell({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const unread = useUnreadCount(pathname);
  const selected: AdminMenuKey | undefined = resolveNavKey(pathname) ?? resolveIdentityNavKey(pathname) ?? resolvePersonalNavKey(pathname) ?? undefined;

  // 執業主體與審核台的入口依目前身分顯示（MIL-109）。身分載入前不顯示，抓不到也不顯示
  const [identityKind, setIdentityKind] = useState<string | null>(null);
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const response = await fetch('/api/auth/identities');
        if (!response.ok) return;
        const body = (await response.json()) as { data?: { current?: { kind?: string } | null } };
        if (!cancelled) setIdentityKind(body.data?.current?.kind ?? null);
      } catch {
        // 入口只是方便，抓不到就不顯示
      }
    })();
    return () => {
      cancelled = true;
    };
  }, []);

  // 側邊選單的項目、分段與順序由 adminMenuFor 決定：頂部、中間一群「租賃業務」、底部。平台營運者只有審核台（MIL-191、#249）
  const menu = adminMenuFor(identityKind);

  return (
    <ReuiRoot>
      <SidebarProvider>
        <AdminSidebar menu={menu} selected={selected} unread={unread} />
        <SidebarInset className="min-w-0">
          <header className="flex h-12 shrink-0 items-center gap-2 px-4">
            <SidebarTrigger className="-ml-1" aria-label="收合或展開側欄" />
            <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
            <ShellBreadcrumb pathname={pathname} menu={menu} selected={selected} />
          </header>
          {/* 殼層的 App：只提供 message 與 notification 的容器。頁面送出後換頁時，訊息不會跟著頁面卸載。
              component 必須是有效的元素（component=false 在 cssVar 下會讓 antd 警告），所以用 div 並設 display: contents，不產生盒子 */}
          <div className={styles.content}>
            <AntApp component="div" className={styles.messageHost}>
              {children}
            </AntApp>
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
