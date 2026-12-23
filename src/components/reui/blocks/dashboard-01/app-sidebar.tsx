"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/dashboard/components/app-sidebar.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   import 改指 @/components/reui/ui；IconPlaceholder 換成同名的 lucide 圖示。
//   選單不寫死：用後台真實的選單（src/lib/nav 的 adminMenuFor），上方的項目給 NavMain，每個群組給一個 NavDocuments，
//     設定給 NavSecondary（原檔的 Get Help、Search 後台沒有，拿掉）。選單的圖示和後台側欄同一組（ShellPreview 的 MENU_ICON_NAMES），是 lucide（原檔是 tabler，專案沒有裝）。
//   Sidebar 的 collapsible 用 offcanvas（原檔 none 加 border-r）：桌面的外觀相同，分隔線由 variant="sidebar" 自己畫。
//   左上角寫組織名稱（原檔是「Acme Inc.」），連結用 next/link（專案的 lint 規則）；左下角是目前的使用者。
import * as React from "react"
import Link from "next/link"
import {
  Bell,
  BriefcaseBusiness,
  CommandIcon,
  House,
  Inbox,
  ListTodo,
  MessagesSquare,
  SettingsIcon,
} from "lucide-react"

import { MENU_ICON_NAMES } from "@/components/reui/showcase/ShellPreview"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/reui/ui/sidebar"

import { NavDocuments } from "./nav-documents"
import { NavMain } from "./nav-main"
import { NavSecondary } from "./nav-secondary"
import { NavUser, type AccountActions } from "./nav-user"

const ICONS = { ListTodo, House, MessagesSquare, BriefcaseBusiness, Inbox, Bell }

interface MenuEntry {
  key: string
  label: string
  href: string
}

export interface AppSidebarData {
  org: string
  /** 第一組選單的標題。 */
  topLabel?: string
  menu: {
    top: readonly MenuEntry[]
    groups: readonly { title: string; items: readonly MenuEntry[] }[]
    bottom: readonly MenuEntry[]
  }
  /** 設定入口的名稱（選單底部）。 */
  settingsLabel: string
  /** 目前這一頁的選單項目。 */
  selected: string
  user: { name: string; org: string }
  /** 使用者選單的動作。沒給的項目不顯示。 */
  account?: AccountActions
}

function iconOf(key: string) {
  const Icon = ICONS[MENU_ICON_NAMES[key] as keyof typeof ICONS]
  return Icon ? <Icon aria-hidden /> : null
}

export function AppSidebar({
  data,
  ...props
}: { data: AppSidebarData } & React.ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar collapsible="offcanvas" {...props}>
      <SidebarHeader className="border-b">
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton
              asChild
              className="data-[slot=sidebar-menu-button]:p-1.5!"
            >
              <Link href="/" prefetch={false}>
                <CommandIcon className="size-5!" aria-hidden />
                <span className="text-base font-semibold">{data.org}</span>
              </Link>
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <NavMain
          label={data.topLabel}
          items={data.menu.top.map((item) => ({
            title: item.label,
            url: item.href,
            icon: iconOf(item.key),
            isActive: item.key === data.selected,
          }))}
        />
        {data.menu.groups.map((group) => (
          <NavDocuments
            key={group.title}
            label={group.title}
            items={group.items.map((item) => ({
              name: item.label,
              url: item.href,
              icon: iconOf(item.key),
              isActive: item.key === data.selected,
            }))}
          />
        ))}
        {data.menu.bottom.length > 0 && (
          <NavSecondary
            items={[
              {
                title: data.settingsLabel,
                url: data.menu.bottom[0].href,
                icon: <SettingsIcon aria-hidden />,
              },
            ]}
            className="mt-auto"
          />
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={data.user} account={data.account} />
      </SidebarFooter>
    </Sidebar>
  )
}
