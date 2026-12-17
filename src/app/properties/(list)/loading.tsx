import PropertyListSkeleton from '@/components/property-next/PropertyListSkeleton';

// 物件列表載入中：顯示骨架畫面，不整頁轉圈（MIL-177）。版面與列表對齊（外框、頁首、工具列與列），載入完成時不跳動（#832）。
export default function Loading() {
  return <PropertyListSkeleton />;
}
