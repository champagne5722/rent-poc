import FilterBar from '@/components/reui/patterns/FilterBar';
import ListRow from '@/components/reui/patterns/ListRow';
import RowGroup from '@/components/reui/patterns/RowGroup';
import { Skeleton } from '@/components/reui/ui/skeleton';
import PageFrame from './PageFrame';

// 列表版型載入中的骨架（#1130）：用和 ListTemplate 相同的外框與組合元件，載入完成時版面不跳動。不整頁轉圈。
// 頁首只有頁面名稱，沒有動作。
const ROWS = ['a', 'b', 'c', 'd', 'e', 'f'] as const;

export default function ListSkeleton({ title, withFilter = true }: { title: string; withFilter?: boolean }) {
  return (
    <PageFrame template="list" title={title}>
      {withFilter && (
        <FilterBar label="載入中">
          <Skeleton className="h-(--control-height) w-40 rounded-full" />
        </FilterBar>
      )}
      <RowGroup label="載入中">
        {ROWS.map((id) => (
          <ListRow key={id} row={{ id, title: '' }} loading />
        ))}
      </RowGroup>
    </PageFrame>
  );
}
