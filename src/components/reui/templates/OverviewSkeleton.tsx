import { Skeleton } from '@/components/reui/ui/skeleton';
import PageFrame from './PageFrame';

// 「總覽」頁面範本的載入骨架：外框、頁首列與內容欄的位置和 OverviewTemplate 相同，載入完成時不跳動，主題也不會先舊後新。
// 放進 loading.tsx，取代整頁轉圈。
export default function OverviewSkeleton({ title }: { title: string }) {
  return (
    <PageFrame title={title}>
      <div aria-busy="true" aria-label="載入中" className="mx-auto flex w-full max-w-(--content-max-width) flex-col gap-6 px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)">
        <Skeleton className="h-8 w-40" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-36 w-full" />
        <Skeleton className="h-36 w-full" />
      </div>
    </PageFrame>
  );
}
