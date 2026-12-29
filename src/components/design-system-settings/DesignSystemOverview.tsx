'use client';

import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { useOfficialSidebar } from '@/components/shell/use-official-sidebar';
import { OVERVIEW_HEADING, overviewTables } from '@/lib/design-system/showcase-view';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { NAV_LABEL } from '@/lib/nav/labels';

// 設計系統展示站的總覽（設定 › 設計系統，#1132、#1633）：現行官方外觀的示範與原型，一列一頁。
// 這個檔只選版型並傳資料（G5）：內容在 lib/design-system/showcase-view.ts 與 catalog.ts。側欄是真實的選單與登入身分。
/** 只建一次：每次重畫都換一份新的資料時，表格會跳回第一頁（側欄載入完就會重畫一次）。 */
const TABLES = overviewTables();

export default function DesignSystemOverview({ forbidden = false }: { forbidden?: boolean }) {
  const { sidebar, home } = useOfficialSidebar();
  return (
    <DashboardListTemplate
      title={NAV_LABEL.designSystem}
      heading={OVERVIEW_HEADING}
      sidebar={sidebar}
      parent={home}
      tables={TABLES}
      notice={forbidden ? FORBIDDEN_NOTICE : undefined}
    />
  );
}
