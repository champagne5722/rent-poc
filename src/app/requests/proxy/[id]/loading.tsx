import DetailPageSkeleton from '@/components/page/DetailPageSkeleton';

// 代辦申請進度頁載入中：顯示骨架畫面，不整頁轉圈（MIL-258 畫面段甲）。
export default function Loading() {
  return <DetailPageSkeleton withAction={false} />;
}
