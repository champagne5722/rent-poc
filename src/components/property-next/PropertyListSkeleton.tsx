'use client';

// 物件列表的載入骨架（#832）：外框、頁首、工具列與列，版面與 PropertyListNext 對齊，載入完成時不跳動。
// 放進 loading.tsx，取代整頁轉圈。

import ReuiRoot from '@/components/reui/ReuiRoot';
import { Skeleton } from '@/components/reui/ui/skeleton';

const ROWS = 8;

export default function PropertyListSkeleton() {
  return (
    <ReuiRoot className="flex min-h-[480px] flex-col overflow-hidden rounded-xl border bg-background">
      <div className="flex flex-1 flex-col" aria-busy="true" aria-label="載入中">
        <div className="flex h-12 shrink-0 items-center gap-3 border-b px-6">
          <Skeleton className="size-4" />
          <Skeleton className="h-4 w-12" />
          <Skeleton className="h-4 w-20" />
          <Skeleton className="ml-auto h-7 w-24" />
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2 border-b px-6 py-2">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="ml-auto h-7 w-20" />
        </div>
        <div className="flex-1">
          {Array.from({ length: ROWS }, (_, i) => (
            <div key={i} className="flex min-h-11 items-center gap-3 border-b px-6">
              <Skeleton className="size-4" />
              <Skeleton className="h-4 w-40" />
              <Skeleton className="h-4 w-64" />
            </div>
          ))}
        </div>
      </div>
    </ReuiRoot>
  );
}
