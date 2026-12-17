import WorkspaceSkeleton from '@/components/workspace/WorkspaceSkeleton';

// 案件詳情載入中：顯示骨架畫面，不整頁轉圈（MIL-184）。版面與工作區加資訊區對齊，載入完成時不跳動（#832）。
export default function Loading() {
  return <WorkspaceSkeleton />;
}
