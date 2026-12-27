// 側欄：結構與類別照 src/components/reui/blocks/sidebar-07 的 app-sidebar、team-switcher、nav-projects、nav-user。
// 「資產總覽」的圖示和舊側欄（AdminSidebar）相同；官方外框的共用選單（shell-data.ts 的 MENU_ICON_NAMES）沒有登記它。
// 差別只有一個：這次不走的項目用官方選單按鈕的 disabled（變淡），滑過時游標是禁止、提示寫「這次不能按」。
import type { ComponentProps, ReactNode } from 'react';
import { Avatar, AvatarFallback } from '@/components/reui/official/ui/avatar';
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail } from '@/components/reui/official/ui/sidebar';
import { BellIcon, BriefcaseBusinessIcon, ChevronRightIcon, GalleryVerticalEndIcon, HouseIcon, InboxIcon, LayoutGridIcon, ListTodoIcon, MessagesSquareIcon, Settings2Icon } from 'lucide-react';
import type { AppSidebarData as RealSidebarData } from '@/components/reui/blocks/sidebar-07/app-sidebar';

export type AppSidebarData = RealSidebarData;

const ICONS: Record<string, ReactNode> = { workbench: <ListTodoIcon />, 'owner-overview': <LayoutGridIcon />, properties: <HouseIcon />, inquiries: <MessagesSquareIcon />, cases: <BriefcaseBusinessIcon />, requests: <InboxIcon />, notifications: <BellIcon /> };

function Off({ children }: { children: ReactNode }) {
  return (
    <SidebarMenuItem className="cursor-not-allowed" title="這次不能按">
      <SidebarMenuButton disabled>{children}</SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function Plate({ mark, title, note }: { mark: ReactNode; title: string; note: string }) {
  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <SidebarMenuButton size="lg" asChild className="hover:bg-transparent active:bg-transparent">
          <div>
            {mark}
            <div className="grid flex-1 text-left text-sm leading-tight">
              <span className="truncate font-medium">{title}</span>
              <span className="truncate text-xs">{note}</span>
            </div>
          </div>
        </SidebarMenuButton>
      </SidebarMenuItem>
    </SidebarMenu>
  );
}

export function AppSidebar({ data, ...props }: { data: AppSidebarData } & ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <Plate
          title={data.org}
          note={data.product}
          mark={
            <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
              <GalleryVerticalEndIcon />
            </div>
          }
        />
      </SidebarHeader>
      <SidebarContent>
        {data.menu.groups.map((group) => (
          <SidebarGroup key={group.title || 'top'}>
            {group.title && <SidebarGroupLabel>{group.title}</SidebarGroupLabel>}
            <SidebarMenu>
              {group.items.map((item) =>
                item.key === data.selected ? (
                  <SidebarMenuItem key={item.key}>
                    <SidebarMenuButton asChild isActive tooltip={item.label}>
                      <a href={`#${item.href}`}>
                        {ICONS[item.key]}
                        <span>{item.label}</span>
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ) : (
                  <Off key={item.key}>
                    {ICONS[item.key]}
                    <span>{item.label}</span>
                  </Off>
                ),
              )}
            </SidebarMenu>
          </SidebarGroup>
        ))}
        <SidebarGroup>
          <SidebarMenu>
            <Off>
              <Settings2Icon />
              <span>{data.settingsLabel}</span>
              <ChevronRightIcon className="ml-auto" />
            </Off>
          </SidebarMenu>
        </SidebarGroup>
      </SidebarContent>
      <SidebarFooter>
        <Plate
          title={data.user.name}
          note={data.user.org}
          mark={
            <Avatar className="h-8 w-8 rounded-lg">
              <AvatarFallback className="rounded-lg">{data.user.name.slice(0, 1)}</AvatarFallback>
            </Avatar>
          }
        />
      </SidebarFooter>
      <SidebarRail aria-label="收合或展開側欄" title="收合或展開側欄" />
    </Sidebar>
  );
}
