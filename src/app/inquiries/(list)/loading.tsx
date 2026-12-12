import ListPageSkeleton from '@/components/page/ListPageSkeleton';

// 詢問列表載入中：顯示骨架畫面，不整頁轉圈（#763）。詢問不能從後台新增，所以沒有動作。
export default function Loading() {
  return <ListPageSkeleton withAction={false} />;
}
