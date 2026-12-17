import WorkspaceSkeleton from '@/components/workspace/WorkspaceSkeleton';

// 合約詳情載入中：顯示骨架畫面，不整頁轉圈（MIL-175）。版面與工作區加資訊區對齊，載入完成時不跳動（#832）。
// 頁首的動作與狀態標籤不畫：它們在頁首右側，高度固定，載入完成時不影響版面。
export default function Loading() {
  return <WorkspaceSkeleton />;
}
