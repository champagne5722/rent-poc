'use client';

import CaseCreateFormDialog from '@/components/case-create/CaseCreateFormDialog';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { useOfficialSidebar } from '@/components/shell/use-official-sidebar';
import type { CaseListRow } from '@/lib/case-list/row';
import { CASE_LIST_ERROR_TEXT, CASE_LIST_HEADING, caseTables } from '@/lib/case-list/tables';

// 正式的案件列表（#1392）：使用者 2026-12-24 認可的案件列表原型（#1128 留言 8024045878，ADR-0119 決議 8）接上真實資料。
// 畫面元件和原型同一組：官方外框（sidebar-07）、DashboardListTemplate、表格資料 caseTables、新增案件的 FormDialogTemplate。
// 和原型的差別只有三件：沒有「原型，假資料」標示、沒有切換狀況的按鈕、內容是真實資料（側欄與麵包屑第一層是真實的選單與登入身分）。
// 資料、權限與登入的行為沿用原本的正式頁（page.tsx 的 loadCaseListNext、loadCanCreateCase）。點一列直接進案件詳情，沒有側邊摘要。
// 這一頁用官方外框的登記在 lib/design-system/official-shell.ts（做法見 docs/agents/ui.md 的「正式頁登記使用官方外框」）。

/** 沒有權限時的原因。左上角的身分切換在還沒換成官方外框的頁（我的待辦）。 */
export const CASE_LIST_FORBIDDEN = '目前的身分沒有查看案件的權限。請到「我的待辦」，從左上角切換身分。';

const hrefOf = (id: string) => `/cases/${encodeURIComponent(id)}`;

export interface CaseListPageProps {
  rows?: readonly CaseListRow[];
  /** 唯讀成員是 false：不顯示「新增案件」（#1249）。 */
  canCreate?: boolean;
  /** 載入中（loading.tsx）與載入失敗。 */
  status?: 'loading' | 'error';
  /** 不是組織身分，或身分沒有列出案件的權限。 */
  forbidden?: boolean;
}

export default function CaseListPage({ rows = [], canCreate, status, forbidden = false }: CaseListPageProps) {
  const { sidebar, home } = useOfficialSidebar();
  return (
    <DashboardListTemplate
      title={CASE_LIST_HEADING.title}
      heading={CASE_LIST_HEADING}
      sidebar={sidebar}
      parent={home}
      views={[]}
      tables={caseTables(rows, hrefOf)}
      status={status === 'loading' ? { kind: 'loading' } : status === 'error' ? { kind: 'error', text: CASE_LIST_ERROR_TEXT, retry: { label: '重新載入', href: '/cases' } } : undefined}
      notice={forbidden ? CASE_LIST_FORBIDDEN : undefined}
      actionNode={canCreate === false || status ? undefined : <CaseCreateFormDialog canCreate={canCreate} />}
    />
  );
}
