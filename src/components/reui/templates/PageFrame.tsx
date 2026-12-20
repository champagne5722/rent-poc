import type { ReactNode } from 'react';
import ReuiRoot from '@/components/reui/ReuiRoot';

// 所有版型共用的外框內層（#1130）：工作區卡片頂端一列頁首，下面一個捲動區。
// 頁首只放頁面名稱與至多一個主要動作（右端，#1128 D10）；主要動作由版型傳進 action，這裡不另外提供別的動作位置。
// 列表與單欄用它，沒有右欄。資訊頁加右欄時再加一個參數（#1128 第三節）。
// data-ds="linear" 讓主題檔的值生效（theme-linear.css），data-template 讓渲染後量測知道這是哪一種版型。
// data-variant 是版型的變體（單欄的 settings，#1132）：渲染後量測用它判斷這一頁能不能有可填元素（G8）。
// frame-fill：後台外框看到這個類別就把自己的頂部列讓給這一列，只留側欄開關（AppShell.module.css）。它要求頁首是它的直接子層。
export type TemplateKind = 'list' | 'info' | 'single';

export interface PageFrameProps {
  template: TemplateKind;
  /** 版型的變體。單欄的設定頁傳 settings。 */
  variant?: string;
  title: string;
  /** 頁首右端的主要動作。至多一個。 */
  action?: ReactNode;
  children: ReactNode;
}

export default function PageFrame({ template, variant, title, action, children }: PageFrameProps) {
  return (
    <ReuiRoot data-ds="linear" data-template={template} data-variant={variant} className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      <header data-slot="page-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b pr-2.5">
        <h1 data-slot="page-name" className="truncate text-sm font-medium">
          {title}
        </h1>
        {action && <div className="ml-auto flex shrink-0 items-center gap-2">{action}</div>}
      </header>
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
    </ReuiRoot>
  );
}
