'use client';

// 後台的側欄（#877，對齊 Linear 的側欄）。由 shadcn 的 Sidebar 元件組成，variant="inset" 讓工作區浮在側欄上。
// 頂端是一行組織名稱，點開切換身分與登出；底部沒有另一個帳號區。項目高 28px（docs/ui/linear-parity.md 的量測值），字級是 legacy-antd-theme.yaml 的 body。
// 「設定」收成一列，點開才看到項目；目前就在設定的頁面時是展開的。
// 選單的項目、分段與順序由 src/lib/nav.ts 的 adminMenuFor 決定，這裡只負責畫。

import Link from 'next/link';
import { useState, type ComponentType } from 'react';
import {
  Bell,
  BriefcaseBusiness,
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  House,
  IdCard,
  Inbox,
  Landmark,
  LayoutGrid,
  ListTodo,
  LogOut,
  MessagesSquare,
  Palette,
  Settings,
  ShieldCheck,
  Users,
  type LucideProps,
} from 'lucide-react';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/reui/ui/collapsible';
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
} from '@/components/reui/ui/sidebar';
import { BRAND_NAME } from '@/lib/brand-name';
import type { AdminMenu, AdminMenuEntry, AdminMenuKey } from '@/lib/nav';
import { NAV_GROUP_LABEL } from '@/lib/nav/labels';
import { identityOptionLabel, logout, sameIdentity, useAccountName, type useIdentities } from './shell-data';
import { SIDEBAR_TOGGLE_LABEL } from './SidebarToggle';


const MENU_ICONS: Record<AdminMenuKey, ComponentType<LucideProps>> = {
  workbench: ListTodo,
  properties: House,
  inquiries: MessagesSquare,
  cases: BriefcaseBusiness,
  requests: Inbox,
  'payment-accounts': Landmark,
  notifications: Bell,
  practitioner: IdCard,
  practice: ShieldCheck,
  desk: ClipboardCheck,
  'design-system': Palette,
  'owner-overview': LayoutGrid,
  members: Users,
};

/** 一行組織名稱。點開是切換身分（有兩種以上身分時，MIL-106）、登入者與登出。 */
function OrganizationMenu({ identities }: { identities: ReturnType<typeof useIdentities> }) {
  const { list, switching, choose } = identities;
  const { displayName } = useAccountName();
  const title = list?.current?.label ?? BRAND_NAME;
  const switchable = list !== null && list.options.length > 1;
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton disabled={switching} className="data-[state=open]:bg-sidebar-accent">
              <span aria-hidden className="flex size-5 shrink-0 items-center justify-center rounded-sm bg-sidebar-primary text-xs font-medium text-sidebar-primary-foreground group-data-[collapsible=icon]:size-4">
                {title.slice(0, 1)}
              </span>
              <span className="truncate font-medium">{title}</span>
              <span className="sr-only">，切換身分與登出</span>
              <ChevronDown className="text-muted-foreground" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent className="min-w-56" align="start" side="bottom" sideOffset={4}>
            {switchable && (
              <>
                <DropdownMenuLabel className="text-xs text-muted-foreground">切換身分</DropdownMenuLabel>
                <DropdownMenuGroup>
                  {list.options.map((item) => {
                    const current = sameIdentity(item, list.current);
                    return (
                      <DropdownMenuItem key={`${item.kind}-${item.orgId ?? ''}`} disabled={current} onSelect={() => void choose(item)}>
                        {identityOptionLabel(item)}
                        {current && <Check className="ml-auto" aria-label="目前的身分" />}
                      </DropdownMenuItem>
                    );
                  })}
                </DropdownMenuGroup>
                <DropdownMenuSeparator />
              </>
            )}
            {displayName && <DropdownMenuLabel className="text-xs text-muted-foreground">{displayName}</DropdownMenuLabel>}
            <DropdownMenuItem onSelect={() => void logout()}>
              <LogOut aria-hidden />
              登出
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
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
            <SidebarMenuButton asChild size="sm" isActive={item.key === selected} tooltip={item.label} className="text-sm">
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

function SettingsMenu({ items, selected }: { items: readonly AdminMenuEntry[]; selected: AdminMenuKey | undefined }) {
  const inSettings = items.some((item) => item.key === selected);
  const [toggled, setToggled] = useState<boolean | null>(null);
  const open = toggled ?? inSettings;
  // 箭頭直接依開合畫出方向，不用旋轉動畫：轉到一半時看起來像換行符號（#1132 的截圖）
  const Chevron = open ? ChevronDown : ChevronRight;
  return (
    <Collapsible open={open} onOpenChange={setToggled}>
      <SidebarMenu>
        <SidebarMenuItem>
          <CollapsibleTrigger asChild>
            <SidebarMenuButton size="sm" tooltip={NAV_GROUP_LABEL.settings} className="text-sm">
              <Settings aria-hidden />
              <span>{NAV_GROUP_LABEL.settings}</span>
              <Chevron className="ml-auto" aria-hidden />
            </SidebarMenuButton>
          </CollapsibleTrigger>
        </SidebarMenuItem>
      </SidebarMenu>
      <CollapsibleContent>
        <MenuItems items={items} selected={selected} unread={0} />
      </CollapsibleContent>
    </Collapsible>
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
        <OrganizationMenu identities={identities} />
      </SidebarHeader>
      <SidebarContent>
        {menu.top.length > 0 && (
          <SidebarGroup className="py-0">
            <SidebarGroupContent>
              <MenuItems items={menu.top} selected={selected} unread={unread} />
            </SidebarGroupContent>
          </SidebarGroup>
        )}
        {menu.groups.map((group) => (
          <SidebarGroup key={group.title} className="pb-0">
            <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <MenuItems items={group.items} selected={selected} unread={unread} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      {menu.bottom.length > 0 && (
        <SidebarFooter aria-label={NAV_GROUP_LABEL.settings}>
          <SettingsMenu items={menu.bottom} selected={selected} />
        </SidebarFooter>
      )}
      <SidebarRail aria-label={SIDEBAR_TOGGLE_LABEL} title={SIDEBAR_TOGGLE_LABEL} />
    </Sidebar>
  );
}
