"use client"

// 由官方工具裝進來的 sidebar-07（做法見 docs/agents/ui.md），結構與類別照原檔。
// 和原檔不同：
//   原檔切換的是團隊，我們切換的是身分（#1392）。選項和後台外框同一份（components/shell/use-official-sidebar.ts 的 identitySwitcher）。
//   選項沒有各自的標誌，也沒有「新增」那一項；選了不在原地換，交給外面（切換成功後整頁換到那個身分的落地頁）。
//   只有一種身分、或沒有傳選項時（原型與展示站）沒有下拉選單，整塊是回首頁的連結，和後台外框只有一種身分時相同。
import Link from "next/link"

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/reui/official/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/reui/official/ui/sidebar"
import { CheckIcon, ChevronsUpDownIcon } from "lucide-react"

/** 可以切換的身分。只有一種身分時不傳。 */
export interface IdentitySwitcherData {
  options: readonly { key: string; label: string; current: boolean }[]
  /** 切換進行中。 */
  busy?: boolean
  onSelect: (key: string) => void
}

export function TeamSwitcher({
  team,
  identities,
}: {
  team: {
    name: string
    logo: React.ReactNode
    plan: string
  }
  identities?: IdentitySwitcherData
}) {
  const { isMobile } = useSidebar()
  const face = (
    <>
      <div className="flex aspect-square size-8 items-center justify-center rounded-lg bg-sidebar-primary text-sidebar-primary-foreground">
        {team.logo}
      </div>
      <div className="grid flex-1 text-left text-sm leading-tight">
        <span className="truncate font-medium">{team.name}</span>
        <span className="truncate text-xs">{team.plan}</span>
      </div>
    </>
  )

  if (!identities) {
    return (
      <SidebarMenu>
        <SidebarMenuItem>
          <SidebarMenuButton size="lg" asChild>
            <Link href="/" prefetch={false}>
              {face}
            </Link>
          </SidebarMenuButton>
        </SidebarMenuItem>
      </SidebarMenu>
    )
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              disabled={identities.busy}
              aria-label={`${team.name}，${team.plan}，切換身分`}
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              {face}
              <ChevronsUpDownIcon className="ml-auto" />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-fit"
            align="start"
            side={isMobile ? "bottom" : "right"}
            sideOffset={4}
          >
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              切換身分
            </DropdownMenuLabel>
            {identities.options.map((option) => (
              <DropdownMenuItem
                key={option.key}
                disabled={option.current}
                onSelect={() => identities.onSelect(option.key)}
                className="gap-2 p-2"
              >
                {option.label}
                {option.current && <CheckIcon className="ml-auto" role="img" aria-label="目前的身分" />}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
