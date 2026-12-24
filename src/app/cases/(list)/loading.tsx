import CaseListPage from '@/components/case-list/CaseListPage';

// 案件列表載入中（MIL-184、#1392）：官方外框裡的骨架列，標題與說明照常，不整頁轉圈。
export default function Loading() {
  return <CaseListPage status="loading" />;
}
