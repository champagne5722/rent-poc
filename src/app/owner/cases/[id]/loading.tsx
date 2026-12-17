import WorkspaceSkeleton from '@/components/workspace/WorkspaceSkeleton';

// 屋主端案件詳情載入中：顯示骨架畫面，不整頁轉圈（MIL-184）。屋主端與後台共用案件詳情的新版版面，骨架也共用（#832）。
export default function Loading() {
  return <WorkspaceSkeleton />;
}
