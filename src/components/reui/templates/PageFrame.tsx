import { Fragment, type ReactNode, type Ref } from 'react';
import Link from 'next/link';
import ReuiRoot from '@/components/reui/ReuiRoot';
import { Breadcrumb, BreadcrumbItem, BreadcrumbLink, BreadcrumbList, BreadcrumbPage, BreadcrumbSeparator } from '@/components/reui/ui/breadcrumb';

// 設計系統 v2 所有頁面範本共用的外框內層：工作區卡片頂端一列 44px 的頁首，下面只有一個捲動區。
// 頁首列只放頁面名稱（和側欄同名，13px／500）；大標題在內容欄，不在這一列。
// 這一筆東西在某個列表底下時（例如案件裡的一份合約），頁面名稱改成麵包屑（trail）：由外到內的上層，最後是這一頁。
// 頁首列右側有兩個位置給頁面類型用：meta 放狀態（標籤、存檔狀態），actions 放動作。只有範本能傳，頁面不直接用這個元件。
// aside 是右側的資訊欄（寬 --aside-width），自己捲動，不跟著內容動；視窗小於 1024px 時不顯示，範本要在頁首給一個打開它的按鈕。
// 捲動區能用鍵盤聚焦（tabIndex 0，名稱是頁面名稱）：內容沒有連結或按鈕時，仍然能用方向鍵與翻頁鍵捲動。
// frame-fill：後台外框看到這個類別就把自己的頂部列讓給這一列，只留側欄開關（AppShell.module.css）。
export interface PageFrameProps {
  title: string;
  trail?: readonly { label: string; href: string }[];
  meta?: ReactNode;
  actions?: ReactNode;
  aside?: ReactNode;
  /** 資訊欄給報讀器的名稱。 */
  asideLabel?: string;
  scrollRef?: Ref<HTMLDivElement>;
  children: ReactNode;
}

export default function PageFrame({ title, trail, meta, actions, aside, asideLabel, scrollRef, children }: PageFrameProps) {
  return (
    <ReuiRoot theme="linear" className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      <header data-slot="page-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b pr-2.5">
        {trail ? (
          <Breadcrumb className="min-w-0">
            <BreadcrumbList className="flex-nowrap font-medium">
              {trail.map((step, index) => (
                <Fragment key={step.href}>
                  <BreadcrumbItem className={index === 0 ? 'shrink-0 max-sm:hidden' : 'min-w-0 max-lg:hidden'}>
                    <BreadcrumbLink asChild className="truncate">
                      <Link href={step.href}>{step.label}</Link>
                    </BreadcrumbLink>
                  </BreadcrumbItem>
                  <BreadcrumbSeparator className={index === 0 ? 'max-sm:hidden' : 'max-lg:hidden'} />
                </Fragment>
              ))}
              <BreadcrumbItem className="min-w-0">
                <BreadcrumbPage data-slot="page-name" className="truncate font-medium">
                  {title}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        ) : (
          <span data-slot="page-name" className="truncate text-sm font-medium">
            {title}
          </span>
        )}
        {meta}
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div className="flex min-h-0 flex-1">
        <div
          ref={scrollRef}
          role="region"
          aria-label={title}
          // 捲動區是這條規則的例外：會捲動的區域必須能用鍵盤聚焦（axe 的 scrollable-region-focusable），不然只用鍵盤的人捲不到下面的內容
          // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
          tabIndex={0}
          data-scroll-region="workspace"
          className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-y-contain outline-none [scrollbar-gutter:stable] [scrollbar-width:thin] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
        >
          {children}
        </div>
        {aside && (
          <aside aria-label={asideLabel} data-slot="page-aside" className="hidden min-h-0 w-(--aside-width) shrink-0 overflow-y-auto border-l [scrollbar-width:thin] lg:block">
            {aside}
          </aside>
        )}
      </div>
    </ReuiRoot>
  );
}
