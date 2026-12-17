import WorkspaceSkeleton from '@/components/workspace/WorkspaceSkeleton';

// 草稿續編載入中：顯示骨架畫面，不整頁轉圈（MIL-176）。版面與 WorkspaceFrame 對齊（#832、#877）。
export default function Loading() {
  return <WorkspaceSkeleton />;
}
