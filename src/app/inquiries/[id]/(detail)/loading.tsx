import DetailPageSkeleton from '@/components/page/DetailPageSkeleton';

// 詢問詳情載入中：顯示骨架畫面，不整頁轉圈（#763）。
export default function Loading() {
  return <DetailPageSkeleton withAction={false} />;
}
