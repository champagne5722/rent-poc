'use client';

// 後台的側欄（Linear 式外框）。結構照 shadcn 的 sidebar-07 與 sidebar-08 block：
// 頂端是身分切換（block 的 team-switcher），中間是選單群組（nav-main），底部是帳號選單（nav-user），variant="inset" 讓工作區浮在側欄上。
// 選單的項目、分段與順序仍由 src/lib/nav.ts 的 adminMenuFor 決定（#249），這裡只負責畫。

import Link from 'next/link';
import type { ComponentType } from 'react';
import {
  Bell,
  BriefcaseBusiness,
  ChevronsUpDown,
  ClipboardCheck,
  FileText,
  House,
  IdCard,
  Inbox,
  Landmark,
  LayoutDashboard,
  LayoutGrid,
  LogOut,
  MessagesSquare,
  ShieldCheck,
  Users,
  type LucideProps,
} from 'lucide-react';
import { Avatar, AvatarFallback } from '@/components/reui/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/reui/ui/dropdown-menu';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuBadge,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarRail,
  useSidebar,
} from '@/components/reui/ui/sidebar';
import type { AdminMenu, AdminMenuEntry, AdminMenuKey } from '@/lib/nav';
import { identityOptionLabel, IDENTITY_KIND_LABEL, logout, sameIdentity, useAccountName, type useIdentities } from './shell-data';

export const BRAND_NAME = '租房雲端管理平台';

const MENU_ICONS: Record<AdminMenuKey, ComponentType<LucideProps>> = {
  workbench: LayoutDashboard,
  properties: House,
  inquiries: MessagesSquare,
  cases: BriefcaseBusiness,
  contracts: FileText,
  requests: Inbox,
  'payment-accounts': Landmark,
  notifications: Bell,
  practitioner: IdCard,
  practice: ShieldCheck,
  desk: ClipboardCheck,
  'owner-overview': LayoutGrid,
  members: Users,
};

/** 頂端：目前身分。帳號有兩種以上身分時點開切換（MIL-106），只有一種時只顯示。 */
function IdentityHeader({ identities }: { identities: ReturnType<typeof useIdentities> }) {
  const { isMobile } = useSidebar();
  const { list, switching, choose } = identities;
  const current = list?.current ?? null;
  const title = current?.label ?? BRAND_NAME;
  const subtitle = current ? `${IDENTITY_KIND_LABEL[current.kind]}・${BRAND_NAME}` : '管理後台';
  const mark = (
    <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sm font-semibold text-sidebar-primary-foreground">
      {title.slice(0, 1)}
    </div>
  );
  const label = (
    <div className="grid flex-1 text-left text-sm leading-tight">
      <span className="truncate font-medium">{title}</span>
      <span className="truncate text-xs text-muted-foreground">{subtitle}</span>
    </div>
  );
  const switchable = Boolean(list && list.options.length > 1);

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        {switchable && list ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <SidebarMenuButton
                size="lg"
                disabled={switching}
                className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
              >
                {mark}
                {label}
                <ChevronsUpDown className="ml-auto" aria-hidden />
              </SidebarMenuButton>
            </DropdownMenuTrigger>
            <DropdownMenuContent className="min-w-56" align="start" side={isMobile ? 'bottom' : 'right'} sideOffset={4}>
              <DropdownMenuLabel className="text-xs text-muted-foreground">切換身分</DropdownMenuLabel>
              <DropdownMenuGroup>
                {list.options.map((item) => (
                  <DropdownMenuItem
                    key={`${item.kind}-${item.orgId ?? ''}`}
                    disabled={sameIdentity(item, list.current)}
                    onSelect={() => void choose(item)}
                  >
                    {identityOptionLabel(item)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            </DropdownMenuContent>
          </DropdownMenu>
        ) : (
          <SidebarMenuButton size="lg" asChild>
            <div>
              {mark}
              {label}
            </div>
          </SidebarMenuButton>
        )}
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

function MenuItems({ items, selected, unread }: { items: readonly AdminMenuEntry[]; selected: AdminMenuKey | undefined; unread: number }) {
  return (
    <SidebarMenu>
      {items.map((item) => {
        const Icon = MENU_ICONS[item.key];
        const badge = item.key === 'notifications' ? unread : 0;
        return (
          <SidebarMenuItem key={item.key}>
            <SidebarMenuButton asChild isActive={item.key === selected} tooltip={item.label}>
              <Link href={item.href} aria-current={item.key === selected ? 'page' : undefined}>
                <Icon aria-hidden />
                <span>{item.label}</span>
              </Link>
            </SidebarMenuButton>
            {badge > 0 && <SidebarMenuBadge aria-label={`${badge} 則未讀`}>{badge > 99 ? '99+' : badge}</SidebarMenuBadge>}
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

/** 底部：登入者與登出。 */
function AccountFooter() {
  const { isMobile } = useSidebar();
  const { displayName, orgName } = useAccountName();
  const name = displayName ?? '帳號';
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="size-8 rounded-lg">
                <AvatarFallback className="rounded-lg">{name.slice(0, 1)}</AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{name}</span>
                {orgName && <span className="truncate text-xs text-muted-foreground">{orgName}</span>}
              </div>
              <ChevronsUpDown className="ml-auto" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" side={isMobile ? 'bottom' : 'right'} align="end" sideOffset={4}>
            <DropdownMenuLabel className="font-normal">
              <div className="grid text-left text-sm leading-tight">
                <span className="truncate font-medium">{name}</span>
                {orgName && <span className="truncate text-xs text-muted-foreground">{orgName}</span>}
              </div>
            </DropdownMenuLabel>
            <DropdownMenuSeparator />
            <DropdownMenuGroup>
              <DropdownMenuItem onSelect={() => void logout()}>
                <LogOut aria-hidden />
                登出
              </DropdownMenuItem>
            </DropdownMenuGroup>
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export default function AdminSidebar({
  menu,
  selected,
  unread,
  identities,
}: {
  menu: AdminMenu;
  selected: AdminMenuKey | undefined;
  unread: number;
  identities: ReturnType<typeof useIdentities>;
}) {
  return (
    <Sidebar variant="inset" collapsible="icon" aria-label="主選單">
      <SidebarHeader>
        <IdentityHeader identities={identities} />
      </SidebarHeader>
      <SidebarContent>
        {menu.top.length > 0 && (
          <SidebarGroup>
            <SidebarGroupContent>
              <MenuItems items={menu.top} selected={selected} unread={unread} />
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {menu.groups.map((group) => (
          <SidebarGroup key={group.title}>
            <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <MenuItems items={group.items} selected={selected} unread={unread} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
        {/* 底部一段沒有標題，貼在側欄下方（#249） */}
        {menu.bottom.length > 0 && (
          <SidebarGroup className="mt-auto" aria-label="設定">
            <SidebarGroupContent>
              <MenuItems items={menu.bottom} selected={selected} unread={unread} />
            </SidebarGroupContent>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarFooter>
        <AccountFooter />
      </SidebarFooter>
      <SidebarRail />
    </Sidebar>
  );
}
