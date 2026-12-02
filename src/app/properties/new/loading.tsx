import FormPageSkeleton from '@/components/page/FormPageSkeleton';

// 登錄物件頁載入中：顯示骨架畫面，不整頁轉圈（#273）。頁面要查資料庫判斷權限。
export default function Loading() {
  return <FormPageSkeleton />;
}
