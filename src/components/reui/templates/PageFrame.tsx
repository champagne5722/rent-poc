import { Fragment, type ReactNode } from 'react';
import Link from 'next/link';
import ReuiRoot from '@/components/reui/ReuiRoot';
import ThemeSwitch from './ThemeSwitch';
import type { DsTheme } from './theme';
import { Separator } from '@/components/reui/ui/separator';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';

// 所有版型共用的外框內層（#1130、#1131）：工作區卡片頂端一列頁首，下面一個捲動區；資訊頁另有右欄。
// 頁首左邊是頁面名稱；資訊頁改成麵包屑「列表名稱 › 這一筆」，頁面標題（h1）在內容欄。
// 頁首右端依序是工具（資訊頁的「第 n／共 m」與右欄開關）與至多一個主要動作（#1128 D10）。主要動作由版型傳進 action，這裡不另外提供別的動作位置。
// 右欄只有資訊頁有（#1128 第三節）：寬度是主題的 --aside-width，視窗窄於 lg 時收起，由版型提供開關。
// data-ds="linear" 讓主題檔的值生效（theme-linear.css），data-template 讓渲染後量測知道這是哪一種版型。
// data-variant 是版型的變體（單欄的 settings，#1132）：渲染後量測用它判斷這一頁能不能有可填元素（G8）。
// 頁首右端到卡片右緣的距離讀代號 --header-edge-x：預設 10px（theme-linear.css），reui 是 12px，與左端的側欄開關一致（theme-reui.css）。
// reui 的頁面標題（h1）用 data-type="page-title"，字級與字重在主題檔的標題三級（頁面 20px／600、區塊 16px／600、內文 14px／400）。
// frame-fill：後台外框看到這個類別就把自己的頂部列讓給這一列，只留側欄開關（AppShell.module.css）。它要求頁首是它的直接子層。
// reui 的頁首照 shadcn/ui 的 sidebar-08（MIT，Copyright (c) 2023 shadcn）：側欄開關與頁面名稱之間有一條直的分隔線。開關由後台外框（AppShell）提供。
//   https://github.com/shadcn-ui/ui/tree/b37b8de86abf8da35698ac8a0249118959330ed6/apps/v4/registry/new-york-v4/blocks/sidebar-08
// shell 是展示站的外框示範頁（ShellTemplate），不是產品頁的版型。
export type TemplateKind = 'list' | 'info' | 'single' | 'shell';

/** 麵包屑：第一層、中間的層（trail）與這一頁（current）。 */
export interface Breadcrumb {
  label: string;
  href: string;
  trail?: readonly { label: string; href: string }[];
  current?: string;
}

export interface PageFrameProps {
  template: TemplateKind;
  /** 版型的變體。單欄的設定頁傳 settings。 */
  variant?: string;
  title: string;
  /** 有值時頁首左邊是麵包屑「列表名稱 › 這一筆」（current，沒傳時用 title），不寫 h1（資訊頁的 h1 在內容欄）。trail 是第一層與這一頁之間的層。 */
  breadcrumb?: Breadcrumb;
  /** 頁首右端、主要動作之前的工具，例如「第 n／共 m」。 */
  tools?: ReactNode;
  /** 頁首右端的主要動作。至多一個。 */
  action?: ReactNode;
  /** 設計系統展示站的尺寸主題（#1132）。傳了才加 data-theme 並在頁首出現切換開關；其他後台頁面不傳，外觀不變。 */
  theme?: DsTheme;
  /** 右欄。只有資訊頁傳。 */
  aside?: ReactNode;
  /** 右欄的內容還在載入（骨架）：標上 aria-busy，報讀器知道這一份還沒有內容。 */
  asideBusy?: boolean;
  children: ReactNode;
}

export default function PageFrame({ template, variant, title, breadcrumb, tools, action, theme, aside, asideBusy, children }: PageFrameProps) {
  const region = (
    <div
      role="region"
      aria-label={title}
      // 捲動區是這條規則的例外：會捲動的區域必須能用鍵盤聚焦（axe 的 scrollable-region-focusable）
      // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
      tabIndex={0}
      data-scroll-region="workspace"
      className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain outline-none focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:ring-inset"
    >
      {children}
    </div>
  );
  return (
    <ReuiRoot data-ds="linear" data-theme={theme === 'reui' ? 'reui' : undefined} data-template={template} data-variant={variant} className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      <header data-slot="page-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b pr-(--header-edge-x)">
        {theme === 'reui' && <Separator orientation="vertical" className="mr-2 data-vertical:h-4 data-vertical:self-auto" />}
        {breadcrumb ? (
          <Breadcrumb aria-label="目前位置" className="min-w-0 flex-1">
            <BreadcrumbList className="flex-nowrap">
              <BreadcrumbItem className="shrink-0">
                <BreadcrumbLink asChild>
                  <Link href={breadcrumb.href}>{breadcrumb.label}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              {breadcrumb.trail?.map((step) => (
                <Fragment key={step.href}>
                  <BreadcrumbItem className="shrink-0">
                    <BreadcrumbLink asChild>
                      <Link href={step.href}>{step.label}</Link>
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator />
                </Fragment>
              ))}
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage data-slot="page-name" className="truncate">
                  {breadcrumb.current ?? title}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : (
          <h1 data-slot="page-name" data-type={theme === 'reui' ? 'page-title' : undefined} className={theme === 'reui' ? 'truncate' : 'truncate text-sm font-medium'}>
            {title}
          </h1>
        )}
        {(tools || action || theme) && (
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {theme && theme !== 'reui' && <ThemeSwitch theme={theme} />}
            {tools}
            {action}
          </div>
        )}
      </header>
      {aside ? (
        <div className="flex min-h-0 flex-1">
          {region}
          {/* data-placement="inline"：原位的右欄。窄於 lg 時收起，內容改在頁首按鈕打開的抽屜（data-placement="sheet"，只在打開時掛上） */}
          <aside
            data-slot="page-aside"
            data-placement="inline"
            aria-label="屬性"
            aria-busy={asideBusy || undefined}
            className={`hidden w-(--aside-width) shrink-0 overflow-y-auto border-l lg:block`}
            data-layer={theme === 'reui' ? 'aside' : undefined}
          >
            {aside}
          </aside>
        </div>
      ) : (
        region
      )}
    </ReuiRoot>
  );
}
