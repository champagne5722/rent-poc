'use client';

import { PanelLeft } from 'lucide-react';
import { Button } from '@/components/reui/ui/button';
import { useSidebar } from '@/components/reui/ui/sidebar';

/** 側欄開關的名稱：頂部列的按鈕與側欄邊緣的細條共用。 */
export const SIDEBAR_TOGGLE_LABEL = '收合或展開側欄';

// 頂部列的側欄開關（#1222）。不用元件庫的 SidebarTrigger：它在按鈕裡寫死英文的隱藏文字，props 換不掉，而基礎元件不改寫（G3）。
// 外觀、大小與 data-slot 和 SidebarTrigger 相同，主題檔與渲染後量測靠 data-slot 找到它。
export default function SidebarToggle({ className }: { className?: string }) {
  const { toggleSidebar } = useSidebar();
  return (
    <Button type="button" data-sidebar="trigger" data-slot="sidebar-trigger" variant="ghost" size="icon-sm" className={className} aria-label={SIDEBAR_TOGGLE_LABEL} onClick={toggleSidebar}>
      <PanelLeft aria-hidden />
    </Button>
  );
}
