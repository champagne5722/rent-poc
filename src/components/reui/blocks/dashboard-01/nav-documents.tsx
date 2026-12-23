"use client"

// 來源：https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/bases/radix/blocks/dashboard-01/components/nav-documents.tsx
// 授權：MIT，Copyright (c) 2023 shadcn
// 和原檔不同的地方（#1222）：
//   import 改指 @/components/reui/ui。
//   群組名稱從參數來（原檔寫死「Documents」），一個選單群組（資產、業務）用一次。
//   拿掉每一項的「⋯」選單（Open、Share、Delete）與最後的「More」：後台的選單沒有這些動作。
//   多 isActive：目前這一頁的選單項目反白。
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/reui/ui/sidebar"

export function NavDocuments({
  label,
  items,
}: {
  label: string
  items: {
    name: string
    url: string
    icon: React.ReactNode
    isActive?: boolean
  }[]
}) {
  return (
    <SidebarGroup className="group-data-[collapsible=icon]:hidden">
      <SidebarGroupLabel>{label}</SidebarGroupLabel>
      <SidebarMenu>
        {items.map((item) => (
          <SidebarMenuItem key={item.name}>
            <SidebarMenuButton asChild isActive={item.isActive}>
              <a href={item.url}>
                {item.icon}
                <span>{item.name}</span>
              </a>
            </SidebarMenuButton>
          </SidebarMenuItem>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}
