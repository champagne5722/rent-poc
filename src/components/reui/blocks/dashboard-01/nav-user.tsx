"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/app/(app)/examples/dashboard/components/nav-user.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   import 改指 @/components/reui/ui；IconPlaceholder 換成同名的 lucide 圖示。
//   第二行寫所屬的組織，不寫 email；沒有大頭照，用名字的第一個字。
//   選單只放有作用的項目：通知（連到通知頁）與登出，由外面傳進來（account），沒傳的不顯示。原檔的 Account、Billing 後台沒有對應的頁面，拿掉。
//   登出進行中時停用，失敗時恢復可按並寫出原因。
import * as React from "react"
import Link from "next/link"
import {
  BellIcon,
  EllipsisVerticalIcon,
  LogOutIcon,
} from "lucide-react"

import {
  Avatar,
  AvatarFallback,
} from "@/components/reui/ui/avatar"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/reui/ui/dropdown-menu"
import {
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "@/components/reui/ui/sidebar"

/** 使用者選單的動作。 */
export interface AccountActions {
  /** 通知頁的網址。 */
  notificationsHref?: string
  /** 登出。失敗時回傳 false。 */
  onLogout?: () => Promise<boolean>
}

export function NavUser({
  user,
  account,
}: {
  user: {
    name: string
    org: string
  }
  account?: AccountActions
}) {
  const { isMobile } = useSidebar()
  const initial = user.name.slice(0, 1)
  const [logoutState, setLogoutState] = React.useState<"idle" | "busy" | "failed">("idle")

  async function logOut() {
    setLogoutState("busy")
    // 成功時整頁換到登入頁，不用恢復
    if (!(await account?.onLogout?.())) setLogoutState("failed")
  }

  return (
    <SidebarMenu>
      <SidebarMenuItem>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <SidebarMenuButton
              size="lg"
              className="data-[state=open]:bg-sidebar-accent data-[state=open]:text-sidebar-accent-foreground"
            >
              <Avatar className="h-8 w-8 rounded-lg grayscale">
                <AvatarFallback data-copy="data" className="rounded-lg">{initial}</AvatarFallback>
              </Avatar>
              <div className="grid flex-1 text-left text-sm leading-tight">
                <span className="truncate font-medium">{user.name}</span>
                <span className="truncate text-xs text-muted-foreground">
                  {user.org}
                </span>
              </div>
              <EllipsisVerticalIcon className="ml-auto size-4" aria-hidden />
            </SidebarMenuButton>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            className="w-(--radix-dropdown-menu-trigger-width) min-w-56 rounded-lg"
            side={isMobile ? "bottom" : "right"}
            align="end"
            sideOffset={4}
          >
            <DropdownMenuLabel className="p-0 font-normal">
              <div className="flex items-center gap-2 px-1 py-1.5 text-left text-sm">
                <Avatar className="h-8 w-8 rounded-lg">
                  <AvatarFallback data-copy="data" className="rounded-lg">{initial}</AvatarFallback>
                </Avatar>
                <div className="grid flex-1 text-left text-sm leading-tight">
                  <span className="truncate font-medium">{user.name}</span>
                  <span className="truncate text-xs text-muted-foreground">
                    {user.org}
                  </span>
                </div>
              </div>
            </DropdownMenuLabel>
            {account?.notificationsHref && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuGroup>
                  <DropdownMenuItem asChild>
                    <Link href={account.notificationsHref} prefetch={false}>
                      <BellIcon aria-hidden />
                      通知
                    </Link>
                  </DropdownMenuItem>
                </DropdownMenuGroup>
              </>
            )}
            {account?.onLogout && (
              <>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  disabled={logoutState === "busy"}
                  onSelect={(event) => {
                    // 選單留著：登出失敗時在原地寫出原因
                    event.preventDefault()
                    void logOut()
                  }}
                >
                  <LogOutIcon aria-hidden />
                  {logoutState === "busy" ? "登出中" : "登出"}
                </DropdownMenuItem>
                {logoutState === "failed" && (
                  <p role="alert" className="px-2 py-1.5 text-sm text-destructive">
                    沒有登出成功，請再試一次。
                  </p>
                )}
              </>
            )}
          </DropdownMenuContent>
        </DropdownMenu>
      </SidebarMenuItem>
    </SidebarMenu>
  )
}
