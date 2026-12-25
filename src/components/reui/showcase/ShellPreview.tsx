'use client';

import { BriefcaseBusiness, ChevronDown, ChevronRight, CircleAlert, ClipboardCheck, House, Inbox, Bell, ListTodo, MessagesSquare, PanelLeft, Settings } from 'lucide-react';
import { StatusBadge, type ListRowData } from '@/components/reui/patterns/ListRow';
import { Alert, AlertDescription } from '@/components/reui/ui/alert';
import { Breadcrumb, BreadcrumbItem, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { Separator } from '@/components/reui/ui/separator';
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarGroupContent,
  SidebarGroupLabel,
  SidebarHeader,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
} from '@/components/reui/ui/sidebar';
import { Skeleton } from '@/components/reui/ui/skeleton';
import { cn } from '@/lib/utils';

// 後台外框的示範（#1132）：側欄、頁首、內容區、右欄放在一起的樣子。整塊不能操作（inert），只給人看。
// 組成照 shadcn/ui 的 sidebar-08（內嵌側欄，工作區浮在側欄上，頁首是側欄開關、分隔線、麵包屑）與 dashboard-01 的 site-header（主要按鈕在頁首右端）。
//   https://github.com/shadcn-ui/ui/tree/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/new-york-v4/blocks/sidebar-08
//   https://github.com/shadcn-ui/ui/blob/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/new-york-v4/blocks/dashboard-01/components/site-header.tsx
//   授權：MIT，Copyright (c) 2023 shadcn。
// 側欄用 collapsible="none"：頁面已經在後台外框的 SidebarProvider 裡，再包一層會寫 cookie 並重複攔截快速鍵。
// 收合成圖示的樣子由外層的 data-collapsible="icon" 帶出來，元件的收合樣式讀的就是這個屬性。
// 工作區不用 SidebarInset：它是 <main>，頁面已經有一個。側欄開關不用 SidebarTrigger：它會收合真正的側欄。

const ICONS = { ListTodo, House, MessagesSquare, BriefcaseBusiness, Inbox, Bell, ClipboardCheck };

/** 選單項目的圖示。和後台側欄（AdminSidebar 的 MENU_ICONS）同一組，兩邊是否一致由 ShellTemplate.render.test.ts 檢查。 */
export const MENU_ICON_NAMES: Record<string, keyof typeof ICONS> = {
  workbench: 'ListTodo',
  properties: 'House',
  inquiries: 'MessagesSquare',
  cases: 'BriefcaseBusiness',
  requests: 'Inbox',
  notifications: 'Bell',
  desk: 'ClipboardCheck',
};

interface MenuEntry {
  key: string;
  label: string;
  /** 選單項目連到哪裡。ReUI 版的外框示範（blocks/sidebar-07）用它。 */
  href?: string;
}

interface Fact {
  label: string;
  value: string;
}

export interface ShellPreviewData {
  id: string;
  title: string;
  /** 給報讀器的說明：示範不能操作，報讀器讀不到裡面的內容。 */
  description: string;
  /** 側欄收合成圖示。 */
  collapsed: boolean;
  org: string;
  menu: { top: readonly MenuEntry[]; groups: readonly { title: string; items: readonly MenuEntry[] }[]; bottom: readonly MenuEntry[] };
  settingsLabel: string;
  /** 選中的選單項目。 */
  selected: string;
  /** 麵包屑：列表名稱與這一筆。 */
  list: string;
  record: string;
  action: { label: string; disabled: boolean };
  owner: string;
  status: NonNullable<ListRowData['status']>;
  section: { title: string; facts: readonly Fact[] };
  aside: { title: string; facts: readonly Fact[] };
  state?: 'loading' | 'error' | 'empty';
  stateText?: string;
  /** 側欄左下角的使用者。ReUI 版的外框示範（blocks/sidebar-07）用它。 */
  user?: { name: string; org: string };
}

function MenuItems({ items, selected }: { items: readonly MenuEntry[]; selected: string }) {
  return (
    <SidebarMenu>
      {items.map((item) => {
        const Icon = ICONS[MENU_ICON_NAMES[item.key]];
        return (
          <SidebarMenuItem key={item.key}>
            <SidebarMenuButton size="sm" isActive={item.key === selected} className="text-sm">
              {Icon && <Icon aria-hidden />}
              <span>{item.label}</span>
            </SidebarMenuButton>
          </SidebarMenuItem>
        );
      })}
    </SidebarMenu>
  );
}

function PreviewSidebar({ data }: { data: ShellPreviewData }) {
  return (
    <Sidebar collapsible="none" className={cn('shrink-0 max-md:hidden', data.collapsed && 'w-12')}>
      <SidebarHeader>
        <SidebarMenu>
          <SidebarMenuItem>
            <SidebarMenuButton>
              <span aria-hidden data-copy="data" className={cn('flex shrink-0 items-center justify-center rounded-sm bg-sidebar-primary text-xs font-medium text-sidebar-primary-foreground', data.collapsed ? 'size-4' : 'size-5')}>
                {data.org.slice(0, 1)}
              </span>
              <span className="truncate font-medium">{data.org}</span>
              <ChevronDown className="ml-auto text-muted-foreground" aria-hidden />
            </SidebarMenuButton>
          </SidebarMenuItem>
        </SidebarMenu>
      </SidebarHeader>
      <SidebarContent>
        <SidebarGroup className="py-0">
          <SidebarGroupContent>
            <MenuItems items={data.menu.top} selected={data.selected} />
          </SidebarGroupContent>
        </SidebarGroup>
        {data.menu.groups.map((group) => (
          <SidebarGroup key={group.title} className="pb-0">
            <SidebarGroupLabel>{group.title}</SidebarGroupLabel>
            <SidebarGroupContent>
              <MenuItems items={group.items} selected={data.selected} />
            </SidebarGroupContent>
          </SidebarGroup>
        ))}
      </SidebarContent>
      {data.menu.bottom.length > 0 && (
        <SidebarFooter>
          <SidebarMenu>
            <SidebarMenuItem>
              <SidebarMenuButton size="sm" className="text-sm">
                <Settings aria-hidden />
                <span>{data.settingsLabel}</span>
                <ChevronRight className="ml-auto" aria-hidden />
              </SidebarMenuButton>
            </SidebarMenuItem>
          </SidebarMenu>
        </SidebarFooter>
      )}
    </Sidebar>
  );
}

function Facts({ facts, loading }: { facts: readonly Fact[]; loading: boolean }) {
  return (
    <dl className="flex flex-col gap-3">
      {facts.map((fact) => (
        <div key={fact.label} className="flex min-w-0 items-center justify-between gap-4">
          <dt className="shrink-0 text-muted-foreground">{fact.label}</dt>
          <dd className="min-w-0 truncate tabular-nums">{loading ? <Skeleton className="h-4 w-24" /> : fact.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function PreviewContent({ data }: { data: ShellPreviewData }) {
  if (data.state === 'error') {
    return (
      <Alert variant="destructive">
        <CircleAlert aria-hidden />
        <AlertDescription>{data.stateText}</AlertDescription>
      </Alert>
    );
  }
  if (data.state === 'empty') {
    return (
      <Empty>
        <EmptyHeader>
          <EmptyDescription>{data.stateText}</EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }
  return (
    <div className="rounded-(--radius-surface) border bg-card p-4">
      <p data-type="title" className="mb-4 text-base font-semibold">
        {data.section.title}
      </p>
      <Facts facts={data.section.facts} loading={data.state === 'loading'} />
    </div>
  );
}

export default function ShellPreview({ data, actionSize }: { data: ShellPreviewData; /** 頁首主要按鈕的尺寸，和版型的頁首相同。 */ actionSize?: 'lg' }) {
  const loading = data.state === 'loading';
  return (
    <div
      inert
      data-slot="specimen"
      data-specimen="shell"
      data-state={data.collapsed ? 'collapsed' : 'expanded'}
      data-collapsible={data.collapsed ? 'icon' : ''}
      className="group flex h-120 overflow-hidden rounded-(--radius-surface) border bg-sidebar"
    >
      <PreviewSidebar data={data} />
      <div className="m-2 ml-0 flex min-w-0 flex-1 flex-col overflow-hidden rounded-(--radius-surface) border bg-background max-md:ml-2">
        <div data-slot="shell-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b px-4">
          <Button type="button" variant="ghost" size="icon-sm" className="-ml-1" aria-label="收合或展開側欄">
            <PanelLeft aria-hidden />
          </Button>
          <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />
          <Breadcrumb aria-label="示範的目前位置" className="min-w-0 flex-1">
            <BreadcrumbList className="flex-nowrap">
              <BreadcrumbItem className="shrink-0">{data.list}</BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage className="truncate">{data.record}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
          <Button type="button" size={actionSize} disabled={data.action.disabled}>
            {data.action.label}
          </Button>
        </div>
        <div className="flex min-h-0 flex-1">
          <div data-slot="shell-content" aria-busy={loading || undefined} className="flex min-w-0 flex-1 flex-col gap-4 p-6">
            <div className="flex min-w-0 items-center gap-3">
              <p className="min-w-0 truncate text-muted-foreground">{data.owner}</p>
              <StatusBadge status={data.status} />
            </div>
            <PreviewContent data={data} />
          </div>
          <div data-slot="shell-aside" data-layer="aside" className="hidden w-(--aside-width) shrink-0 border-l p-6 lg:block">
            <p data-type="title" className="mb-4 text-base font-semibold">
              {data.aside.title}
            </p>
            <Facts facts={data.aside.facts} loading={loading} />
          </div>
        </div>
      </div>
    </div>
  );
}
