"use client"

// 由官方工具裝進來的 sidebar-07（做法見 docs/agents/ui.md），結構與類別照原檔。
// 和原檔不同：
//   目前這一頁的選單項目反白（isActive），用官方元件自己的屬性。
//   側欄收成圖示時，點有下一層的項目會先展開側欄：原檔在收合時點了看不到任何變化。
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/reui/official/ui/collapsible"
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubButton,
  SidebarMenuSubItem,
  useSidebar,
} from "@/components/reui/official/ui/sidebar"
import { ChevronRightIcon } from "lucide-react"

/** 有下一層的選單項目（設定）：點了展開。 */
export function NavMain({
  items,
}: {
  items: {
    title: string
    icon?: React.ReactNode
    items: {
      title: string
      url: string
      isActive?: boolean
    }[]
  }[]
}) {
  const { state, isMobile, setOpen } = useSidebar()
  const iconOnly = state === "collapsed" && !isMobile

  return (
    <SidebarGroup>
      <SidebarMenu>
        {items.map((item) => (
          <Collapsible
            key={item.title}
            asChild
            defaultOpen={item.items.some((subItem) => subItem.isActive)}
            className="group/collapsible"
          >
            <SidebarMenuItem>
              <CollapsibleTrigger asChild>
                <SidebarMenuButton
                  tooltip={item.title}
                  onClick={() => {
                    if (iconOnly) setOpen(true)
                  }}
                >
                  {item.icon}
                  <span>{item.title}</span>
                  <ChevronRightIcon className="ml-auto transition-transform duration-200 group-data-[state=open]/collapsible:rotate-90" />
                </SidebarMenuButton>
              </CollapsibleTrigger>
              <CollapsibleContent>
                <SidebarMenuSub>
                  {item.items.map((subItem) => (
                    <SidebarMenuSubItem key={subItem.title}>
                      <SidebarMenuSubButton asChild isActive={subItem.isActive}>
                        <a href={subItem.url}>
                          <span>{subItem.title}</span>
                        </a>
                      </SidebarMenuSubButton>
                    </SidebarMenuSubItem>
                  ))}
                </SidebarMenuSub>
              </CollapsibleContent>
            </SidebarMenuItem>
          </Collapsible>
        ))}
      </SidebarMenu>
    </SidebarGroup>
  )
}
