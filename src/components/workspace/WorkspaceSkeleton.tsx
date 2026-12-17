'use client';

// 工作區加資訊區的載入骨架（#832）：版面與 WorkspaceFrame 對齊，載入完成時不跳動。
// 同樣的根類別 workspace-frame（後台外框因此拿掉留白）、同高的頁首、同寬的資訊區；精靈另有底部按鈕列。
// 放進 loading.tsx，取代整頁轉圈。和 WorkspaceFrame 一樣不用 <main>：外框已經是頁面唯一的 main 地標。

import ReuiRoot from '@/components/reui/ReuiRoot';
import { Skeleton } from '@/components/reui/ui/skeleton';

export interface WorkspaceSkeletonProps {
  /** 有底部按鈕列（建約精靈）。詳情頁沒有，預設 false。 */
  footer?: boolean;
}

export default function WorkspaceSkeleton({ footer = false }: WorkspaceSkeletonProps) {
  return (
    <ReuiRoot className="workspace-frame">
      <div className="flex min-h-0" aria-busy="true" aria-label="載入中">
        <div className="relative flex w-full min-w-0 flex-1 flex-col">
          <div className="flex h-14 shrink-0 items-center gap-3 border-b px-6">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-5 w-16" />
          </div>
          <div className="flex flex-1 flex-col gap-6 p-6">
            <Skeleton className="h-24 w-full" />
            <Skeleton className="h-10 w-72" />
            <Skeleton className="h-56 w-full" />
          </div>
          {footer && (
            <footer className="flex flex-wrap items-center gap-3 border-t px-6 py-3">
              <Skeleton className="h-8 w-20" />
              <div className="ml-auto flex items-center gap-2">
                <Skeleton className="h-8 w-20" />
                <Skeleton className="h-8 w-24" />
              </div>
            </footer>
          )}
        </div>
        <div className="hidden h-[calc(100svh-16px)] w-[300px] shrink-0 flex-col gap-4 border-l p-4 lg:flex">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </div>
    </ReuiRoot>
  );
}
