"use client"

// 由官方工具裝進來的 sidebar-07（做法見 docs/agents/ui.md），結構與類別照原檔。
// 和原檔不同：
//   每一項的「⋯」選單（View、Share、Delete Project）與最後的「More」拿掉：我們沒有這些功能。
//   群組標題從參數來；目前這一頁的項目反白（isActive）。標題是空的不畫標題列：正式頁的頂部那一段沒有標題，和後台側欄相同（#1392）。
//   收成圖示時照樣顯示圖示，並有提示寫出名稱（tooltip）：原檔這一組收合時整組隱藏，我們的主要頁面在這一組，藏起來就去不了。
import {
  SidebarGroup,
  SidebarGroupLabel,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from "@/components/reui/official/ui/sidebar"

/** 沒有下一層的選單項目：點了換頁。 */
export function NavProjects({
  label,
  projects,
}: {
  label: string
  projects: {
    name: string
    url: string
    icon: React.ReactNode
    isActive?: boolean
  }[]
}) {
  return (
    <SidebarGroup>
      {label && <SidebarGroupLabel>{label}</SidebarGroupLabel>}
      <SidebarMenu>
        {projects.map((item) => (
          <SidebarMenuItem key={item.name}>
            <SidebarMenuButton asChild tooltip={item.name} isActive={item.isActive}>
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
