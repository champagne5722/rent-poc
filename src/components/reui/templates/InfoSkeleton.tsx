import { Skeleton } from '@/components/reui/ui/skeleton';
import PageFrame from './PageFrame';

// 資訊頁版型載入中的骨架（#1131）：用和 InfoTemplate 相同的外框、內容欄寬與右欄，載入完成時版面不跳動。不整頁轉圈。
// 頁首只有麵包屑，沒有動作與「第 n／共 m」。
const SECTIONS = ['a', 'b', 'c'] as const;

export default function InfoSkeleton({ list, title }: { list: { label: string; href: string }; title: string }) {
  return (
    <PageFrame
      template="info"
      title={title}
      breadcrumb={list}
      aside={
        <div className="flex flex-col gap-3 p-4">
          <Skeleton className="h-4 w-24" />
          <Skeleton className="h-4 w-48" />
          <Skeleton className="h-4 w-40" />
        </div>
      }
    >
      <div
        data-slot="page-content"
        aria-busy="true"
        className="mx-auto flex w-full max-w-(--guided-content-max-width) flex-col gap-(--section-gap) px-(--content-padding-x) pt-(--content-padding-top) pb-(--content-padding-bottom)"
      >
        <div className="flex flex-col gap-2">
          <Skeleton className="h-7 w-64" />
          <Skeleton className="h-4 w-40" />
        </div>
        {SECTIONS.map((id) => (
          <div key={id} className="flex flex-col gap-3">
            <Skeleton className="h-4 w-32" />
            <Skeleton className="h-20 w-full" />
          </div>
        ))}
      </div>
    </PageFrame>
  );
}
