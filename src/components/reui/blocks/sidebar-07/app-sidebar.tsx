"use client"

// 由官方工具裝進來的 sidebar-07（做法見 docs/agents/ui.md），結構與類別照原檔。
// 和原檔不同：選單不寫死，用後台真實的選單（src/lib/nav 的 adminMenuFor）。
//   沒有下一層的項目照原檔的 NavProjects 畫，一個群組一塊；有下一層的（設定）照原檔的 NavMain 畫。
//   圖示和後台側欄同一組（ShellPreview 的 MENU_ICON_NAMES）。
import * as React from "react"

import { MENU_ICON_NAMES } from "@/components/reui/showcase/ShellPreview"
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarHeader,
  SidebarRail,
} from "@/components/reui/official/ui/sidebar"
import { BellIcon, BriefcaseBusinessIcon, ClipboardCheckIcon, GalleryVerticalEndIcon, HouseIcon, InboxIcon, ListTodoIcon, MessagesSquareIcon, Settings2Icon } from "lucide-react"

import { NavMain } from "./nav-main"
import { NavProjects } from "./nav-projects"
import { NavUser, type AccountActions } from "./nav-user"
import { TeamSwitcher, type IdentitySwitcherData } from "./team-switcher"

const ICONS = {
  ListTodo: <ListTodoIcon />,
  House: <HouseIcon />,
  MessagesSquare: <MessagesSquareIcon />,
  BriefcaseBusiness: <BriefcaseBusinessIcon />,
  Inbox: <InboxIcon />,
  Bell: <BellIcon />,
  ClipboardCheck: <ClipboardCheckIcon />,
}

interface MenuEntry {
  key: string
  label: string
  href: string
}

export interface AppSidebarData {
  org: string
  /** 組織名稱下面的一行。 */
  product: string
  menu: {
    groups: readonly { title: string; items: readonly MenuEntry[] }[]
    /** 設定裡的頁面。 */
    settings: readonly MenuEntry[]
  }
  /** 設定入口的名稱。 */
  settingsLabel: string
  /** 目前這一頁的選單項目。 */
  selected: string
  user: { name: string; org: string }
  /** 使用者選單的動作。沒給的項目不顯示。 */
  account?: AccountActions
  /** 可以切換的身分（正式頁有兩種以上身分時）。沒給時最上面那一格是回首頁的連結。 */
  identities?: IdentitySwitcherData
}

export function AppSidebar({
  data,
  ...props
}: { data: AppSidebarData } & React.ComponentProps<typeof Sidebar>) {
  return (
    <Sidebar collapsible="icon" {...props}>
      <SidebarHeader>
        <TeamSwitcher
          team={{ name: data.org, logo: <GalleryVerticalEndIcon />, plan: data.product }}
          identities={data.identities}
        />
      </SidebarHeader>
      <SidebarContent>
        {data.menu.groups.map((group) => (
          <NavProjects
            key={group.title}
            label={group.title}
            projects={group.items.map((item) => ({
              name: item.label,
              url: item.href,
              icon: ICONS[MENU_ICON_NAMES[item.key]],
              isActive: item.key === data.selected,
            }))}
          />
        ))}
        {data.menu.settings.length > 0 && (
          <NavMain
            // 選單先畫共用項目，讀到登入身分後才有目前這一頁：換 key 重畫，設定才會展開
            key={data.menu.settings.find((item) => item.key === data.selected)?.key ?? "none"}
            items={[
              {
                title: data.settingsLabel,
                icon: <Settings2Icon />,
                items: data.menu.settings.map((item) => ({
                  title: item.label,
                  url: item.href,
                  isActive: item.key === data.selected,
                })),
              },
            ]}
          />
        )}
      </SidebarContent>
      <SidebarFooter>
        <NavUser user={data.user} account={data.account} />
      </SidebarFooter>
      {/* 名稱改中文：原件寫死英文「Toggle Sidebar」 */}
      <SidebarRail aria-label="收合或展開側欄" title="收合或展開側欄" />
    </Sidebar>
  )
}
