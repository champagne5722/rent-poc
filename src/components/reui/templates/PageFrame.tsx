import type { ReactNode } from 'react';
import ReuiRoot from '@/components/reui/ReuiRoot';

// 設計系統 v2 所有頁面範本共用的外框內層：工作區卡片頂端一列 44px 的頁首，下面只有一個捲動區。
// 頁首列只放頁面名稱（和側欄同名，13px／500）；大標題在內容欄，不在這一列。有頁面類型需要頁首動作時，再在這裡加位置。
// 捲動區能用鍵盤聚焦（tabIndex 0，名稱是頁面名稱）：內容沒有連結或按鈕時，仍然能用方向鍵與翻頁鍵捲動。
// frame-fill：後台外框看到這個類別就把自己的頂部列讓給這一列，只留側欄開關（AppShell.module.css）。
// 頁面不直接用這個元件，一律經過 templates/ 裡的頁面範本。
export default function PageFrame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <ReuiRoot theme="linear" className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      <header data-slot="page-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b pr-2.5">
        <span data-slot="page-name" className="truncate text-sm font-medium">
          {title}
        </span>
      </header>
      <div
        role="region"
        aria-label={title}
        // 捲動區是這條規則的例外：會捲動的區域必須能用鍵盤聚焦（axe 的 scrollable-region-focusable），不然只用鍵盤的人捲不到下面的內容
        // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex
        tabIndex={0}
        data-scroll-region="workspace"
        className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain outline-none [scrollbar-gutter:stable] [scrollbar-width:thin] focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:ring-inset"
      >
        {children}
      </div>
    </ReuiRoot>
  );
}
