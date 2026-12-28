// 側欄：從 asset-screens 複製過來，多了一件事：「我的待辦」也走得到。其他照舊：
// 結構與類別照 src/components/reui/blocks/sidebar-07 的 app-sidebar、team-switcher、nav-projects、nav-user。
// 「資產總覽」的圖示和舊側欄（AdminSidebar）相同；官方外框的共用選單（shell-data.ts 的 MENU_ICON_NAMES）沒有登記它。
// 差別只有一個：這次不走的項目和其他項目一樣深、一樣按得下去，按了在下面寫「這份樣本還沒做這一頁」。原本變淡又不能按，看起來像壞掉。
import { useState, type ComponentProps, type ReactNode } from 'react';
import { Avatar, AvatarFallback } from '@/components/reui/official/ui/avatar';
import { Sidebar, SidebarContent, SidebarFooter, SidebarGroup, SidebarGroupLabel, SidebarHeader, SidebarMenu, SidebarMenuButton, SidebarMenuItem, SidebarRail, useSidebar } from '@/components/reui/official/ui/sidebar';
import { BellIcon, BriefcaseBusinessIcon, ChevronRightIcon, GalleryVerticalEndIcon, HouseIcon, InboxIcon, LayoutGridIcon, ListTodoIcon, MessagesSquareIcon, Settings2Icon } from 'lucide-react';
import type { AppSidebarData as RealSidebarData } from '@/components/reui/blocks/sidebar-07/app-sidebar';

export type AppSidebarData = RealSidebarData;

/** 走得到的項目：選單的識別字對到這份原型的網址。 */
const HREF: Record<string, string> = { properties: '/properties', workbench: '/properties/todo' };
const ICONS: Record<string, ReactNode> = { workbench: <ListTodoIcon />, 'owner-overview': <LayoutGridIcon />, properties: <HouseIcon />, inquiries: <MessagesSquareIcon />, cases: <BriefcaseBusinessIcon />, requests: <InboxIcon />, notifications: <BellIcon /> };

function Off({ children, open, onOpen }: { children: ReactNode; open: boolean; onOpen: () => void }) {
  return (
    <SidebarMenuItem>
      <SidebarMenuButton onClick={onOpen}>{children}</SidebarMenuButton>
      <p role="status" className="px-3 text-xs text-muted-foreground not-empty:py-1 group-data-[collapsible=icon]:hidden">
        {open ? '這份樣本還沒做這一頁' : ''}
      </p>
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
  // 手機上選完就收起側欄
  const { setOpenMobile } = useSidebar();
  const [asked, setAsked] = useState('');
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
                HREF[item.key] ? (
                  <SidebarMenuItem key={item.key}>
                    <SidebarMenuButton asChild isActive={item.key === data.selected} tooltip={item.label}>
                      <a href={`#${HREF[item.key]}`} aria-current={item.key === data.selected ? 'page' : undefined} onClick={() => setOpenMobile(false)}>
                        {ICONS[item.key]}
                        <span>{item.label}</span>
                      </a>
                    </SidebarMenuButton>
                  </SidebarMenuItem>
                ) : (
                  <Off key={item.key} open={asked === item.key} onOpen={() => setAsked(item.key)}>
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
            <Off open={asked === 'settings'} onOpen={() => setAsked('settings')}>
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
