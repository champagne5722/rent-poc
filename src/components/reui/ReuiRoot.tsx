'use client';

import './reui.css';
import { TooltipProvider } from '@/components/reui/ui/tooltip';
import { cn } from '@/lib/utils';

// 新框架（shadcn/ui 加 ReUI，#778）頁面的根容器。改版過的頁面把內容包在這裡：
// 載入 reui.css、給 .reui-root 的基礎樣式範圍（等同 preflight 的部分），並提供 Tooltip 需要的 Provider。
// 和 antd 共存期間，舊頁面不經過這個元件，也就不受新框架的樣式影響。
export default function ReuiRoot({ className, children }: { className?: string; children: React.ReactNode }) {
  return (
    <TooltipProvider>
      <div className={cn('reui-root', className)}>{children}</div>
    </TooltipProvider>
  );
}
