'use client';

import { useEffect, useState } from 'react';
import { App as AntApp, Badge, Flex, Layout, Menu, Typography } from 'antd';
import type { MenuProps } from 'antd';
import {
  DashboardOutlined,
  HomeOutlined,
  FileTextOutlined,
  BellOutlined,
  ProfileOutlined,
  SafetyCertificateOutlined,
  AuditOutlined,
  IdcardOutlined,
  AppstoreOutlined,
  BankOutlined,
  InboxOutlined,
  MessageOutlined,
  TeamOutlined,
} from '@ant-design/icons';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import ShellHeader from './ShellHeader';
import { isAuthScreen } from '@/lib/auth/auth-screens';
import {
  adminMenuFor,
  resolveIdentityNavKey,
  resolvePersonalNavKey,
  resolveNavKey,
  resolveRegionName,
  shellFor,
  type AdminMenuEntry,
  type AdminMenuKey,
  type IdentityNavKey,
  type NavKey,
  type PersonalNavKey,
} from '@/lib/nav';
import { NOTIFICATIONS_CHANGED_EVENT } from '@/lib/notifications/client-events';
import styles from './AppShell.module.css';

const NAV_ICONS: Record<NavKey, React.ReactNode> = {
  workbench: <DashboardOutlined />,
  properties: <HomeOutlined />,
  inquiries: <MessageOutlined />,
  cases: <ProfileOutlined />,
  contracts: <FileTextOutlined />,
  requests: <InboxOutlined />,
  'payment-accounts': <BankOutlined />,
  notifications: <BellOutlined />,
};

const PERSONAL_NAV_ICONS: Record<PersonalNavKey, React.ReactNode> = {
  practitioner: <IdcardOutlined />,
};

const IDENTITY_NAV_ICONS: Record<IdentityNavKey, React.ReactNode> = {
  practice: <SafetyCertificateOutlined />,
  desk: <AuditOutlined />,
  'owner-overview': <AppstoreOutlined />,
  members: <TeamOutlined />,
};

const MENU_ICONS: Record<AdminMenuKey, React.ReactNode> = { ...NAV_ICONS, ...PERSONAL_NAV_ICONS, ...IDENTITY_NAV_ICONS };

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

// 未讀數（MIL-120）：換頁時重新讀，通知頁標已讀後靠事件通知殼層更新。讀不到（沒登入、網路錯誤）就不顯示徽章
function useUnreadCount(pathname: string): number {
  const [unread, setUnread] = useState(0);
  useEffect(() => {
    let cancelled = false;
    const load = () =>
      fetch('/api/notifications/unread-count')
        .then((res) => (res.ok ? res.json() : null))
        .then((body: { data?: { unread?: number } } | null) => {
          if (!cancelled) setUnread(body?.data?.unread ?? 0);
        })
        .catch(() => undefined);
    const reload = () => void load();
    reload();
    window.addEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
    return () => {
      cancelled = true;
      window.removeEventListener(NOTIFICATIONS_CHANGED_EVENT, reload);
    };
  }, [pathname]);
  return unread;
}

// Sider 的寬度是 antd 的屬性，沒有元件層 token，所以留在這裡當具名常數。
const SIDER_WIDTH = 224;
// 窄螢幕（antd md 斷點以下，768px）側欄自動收合，收合後寬度 0，內容占滿寬度。寬螢幕收合仍是 80px 的 icon 欄。
const SIDER_COLLAPSED_WIDTH = 80;
const SIDER_NARROW_COLLAPSED_WIDTH = 0;

// 登入由 MIL-103 提供：未登入的請求在 proxy 與根 layout 就被導向 /login，到這裡的都有 session
// 後台殼層＝亮色 collapsible side menu（規格 §4，MIL-173）：antd Layout＋Sider＋Menu mode="inline"，不引入 ProLayout。
// 顏色、高度、選中態都來自 DESIGN.md 的 Layout 與 Menu token，這裡沒有色碼、px 與 inline style。
function AdminShell({ pathname, children }: { pathname: string; children: React.ReactNode }) {
  const [collapsed, setCollapsed] = useState(false);
  const [narrow, setNarrow] = useState(false);

  const unread = useUnreadCount(pathname);
  const selected = resolveNavKey(pathname) ?? resolveIdentityNavKey(pathname) ?? resolvePersonalNavKey(pathname);
  // 一級頁面沒有區域名稱，二級以下顯示上層的選單名稱（#249）
  const regionName = resolveRegionName(pathname);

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
  const toItem = (item: AdminMenuEntry): NonNullable<MenuProps['items']>[number] => {
    const badge = item.key === 'notifications' ? unread : 0;
    return {
      key: item.key,
      // 收合時只剩 icon，用小圓點提示有未讀
      icon: badge > 0 && collapsed ? <Badge dot>{MENU_ICONS[item.key]}</Badge> : MENU_ICONS[item.key],
      label: (
        <Link href={item.href}>
          <Flex gap="small" align="center" component="span">
            {item.label}
            {badge > 0 && !collapsed && <Badge count={badge} overflowCount={99} size="small" aria-label={`${badge} 則未讀`} />}
          </Flex>
        </Link>
      ),
    };
  };
  const selectedKeys = selected ? [selected] : [];

  return (
    <Layout className={styles.root}>
      <Layout.Sider
        theme="light"
        className={styles.sider}
        collapsible
        collapsed={collapsed}
        onCollapse={setCollapsed}
        width={SIDER_WIDTH}
        breakpoint="md"
        onBreakpoint={setNarrow}
        collapsedWidth={narrow ? SIDER_NARROW_COLLAPSED_WIDTH : SIDER_COLLAPSED_WIDTH}
      >
        <div className={styles.siderBody}>
          {/* 選單頂端只放品牌，不放頁內操作按鈕（#249）。收合時品牌縮成單字 */}
          <div className={collapsed ? styles.brandCollapsed : styles.brand}>
            <Typography.Text strong>{collapsed ? '租' : '租房雲端管理平台'}</Typography.Text>
          </div>

          {/* 側欄有兩個選單，各給不同的名稱，輔助技術才分得出來（frontend-guidance H5） */}
          <Menu
            mode="inline"
            aria-label="主選單"
            className={styles.mainMenu}
            selectedKeys={selectedKeys}
            items={[
              ...menu.top.map(toItem),
              // 收合時群組標題不顯示，項目的 icon 與提示文字照常
              ...menu.groups.map((group) => ({
                type: 'group' as const,
                key: `group-${group.title}`,
                label: collapsed ? null : group.title,
                children: group.items.map(toItem),
              })),
            ]}
          />

          {/* 底部一段：無標題，貼在側欄底部，與上面的項目之間留出空間 */}
          {menu.bottom.length > 0 && (
            <Menu mode="inline" aria-label="設定" className={styles.bottomMenu} selectedKeys={selectedKeys} items={menu.bottom.map(toItem)} />
          )}
        </div>
      </Layout.Sider>

      <Layout>
        {/* 頂部列左側是區域名稱，用次要文字色，不與頁首的頁面標題競爭。頁面標題由頁面的 PageHeader 負責（MIL-174）。
            一級頁面不顯示，二級以下顯示上層的選單名稱（#249） */}
        <ShellHeader start={regionName ? <Typography.Text type="secondary">{regionName}</Typography.Text> : null} />
        {/* 殼層的 App：只提供 message 與 notification 的容器。頁面送出後換頁時，訊息不會跟著頁面卸載。
            component 必須是有效的元素（component=false 在 cssVar 下會讓 antd 警告），所以用 div 並設 display: contents，不產生盒子 */}
        <Layout.Content className={styles.content}>
          <AntApp component="div" className={styles.messageHost}>
            {children}
          </AntApp>
        </Layout.Content>
      </Layout>
    </Layout>
  );
}
