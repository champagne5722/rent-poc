'use client';

// 詳情與建立的共用版型的載入骨架（#832、#877）：版面與 WorkspaceFrame 對齊，載入完成時不跳動。
// 同樣的根類別 workspace-frame（後台外框因此讓出頂部列與留白）、同高的頁首、同寬的窄欄與屬性欄。
// 放進 loading.tsx，取代整頁轉圈。和 WorkspaceFrame 一樣不用 <main>：外框已經是頁面唯一的 main 地標。

import ReuiRoot from '@/components/reui/ReuiRoot';
import { Skeleton } from '@/components/reui/ui/skeleton';

export default function WorkspaceSkeleton() {
  return (
    <ReuiRoot className="workspace-frame flex min-h-0 flex-1 flex-col bg-background">
      <header className="flex h-12 shrink-0 items-center gap-3 border-b px-4">
        <Skeleton className="h-4 w-56" />
      </header>
      <div className="grid min-h-0 flex-1 lg:grid-cols-[minmax(0,1fr)_300px]" aria-busy="true" aria-label="載入中">
        <div className="overflow-hidden px-4 py-6 md:px-8 md:py-10">
          <div className="mx-auto flex w-full max-w-[760px] flex-col gap-6">
            <Skeleton className="h-8 w-72" />
            <Skeleton className="h-4 w-48" />
            <Skeleton className="h-36 w-full" />
            <Skeleton className="h-56 w-full" />
          </div>
        </div>
        <div className="hidden flex-col gap-4 border-l p-4 lg:flex">
          <Skeleton className="h-8 w-28" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
          <Skeleton className="h-5 w-full" />
        </div>
      </div>
    </ReuiRoot>
  );
}
