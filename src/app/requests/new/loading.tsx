import FormPageSkeleton from '@/components/page/FormPageSkeleton';

// 產生申請連結頁載入中：顯示骨架畫面，不整頁轉圈（#274）。頁面要查資料庫判斷權限與可選的種類。
export default function Loading() {
  return <FormPageSkeleton />;
}
