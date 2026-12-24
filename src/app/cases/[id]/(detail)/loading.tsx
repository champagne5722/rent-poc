import CaseDetailNext from '@/components/case-detail/CaseDetailNext';

// 案件詳情載入中（MIL-184、#1394）：官方外框裡的骨架，順序和載入後相同（頁首、下一步、屬性、頁籤列、分區），不整頁轉圈。
export default function Loading() {
  return <CaseDetailNext status="loading" />;
}
