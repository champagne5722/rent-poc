import OverviewSkeleton from '@/components/reui/templates/OverviewSkeleton';
import { NAV_LABEL } from '@/lib/nav/labels';

// 資產總覽載入中：顯示「總覽」範本的骨架，不整頁轉圈（MIL-182）。放在 (overview) 路由群組，骨架只套用在總覽。
export default function Loading() {
  return <OverviewSkeleton title={NAV_LABEL.overview} />;
}
