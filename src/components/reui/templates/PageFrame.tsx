import type { ReactNode } from 'react';
import ReuiRoot from '@/components/reui/ReuiRoot';

// 設計系統 v2 所有頁面範本共用的外框內層：工作區卡片頂端一列 44px 的頁首，下面只有一個捲動區。
// 頁首列只放頁面名稱（和側欄同名，13px／500）與這種頁面類型允許的動作；大標題在內容欄，不在這一列。
// frame-fill：後台外框看到這個類別就把自己的頂部列讓給這一列，只留側欄開關（AppShell.module.css）。
// 頁面不直接用這個元件，一律經過 templates/ 裡的頁面範本。
export default function PageFrame({ title, actions, children }: { title: string; actions?: ReactNode; children: ReactNode }) {
  return (
    <ReuiRoot theme="linear" className="frame-fill flex min-h-0 flex-1 flex-col bg-background">
      <header data-slot="page-header" className="flex h-(--shell-header-height) shrink-0 items-center gap-2 border-b pr-2.5">
        <span data-slot="page-name" className="truncate text-sm font-medium">
          {title}
        </span>
        {actions && <div className="ml-auto flex shrink-0 items-center gap-2">{actions}</div>}
      </header>
      <div data-scroll-region="workspace" className="min-h-0 flex-1 overflow-y-auto overscroll-y-contain [scrollbar-gutter:stable] [scrollbar-width:thin]">
        {children}
      </div>
    </ReuiRoot>
  );
}
