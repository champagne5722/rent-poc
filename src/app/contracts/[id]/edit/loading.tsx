import WorkspaceSkeleton from '@/components/workspace/WorkspaceSkeleton';

// 草稿續編載入中：顯示骨架畫面，不整頁轉圈（MIL-176）。版面與建約精靈（工作區加資訊區加底部按鈕列）對齊（#832）。
export default function Loading() {
  return <WorkspaceSkeleton footer />;
}
