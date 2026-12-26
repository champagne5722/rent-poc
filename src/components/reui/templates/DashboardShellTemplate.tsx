import { EMPTY_SIDEBAR, HOME, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import { RecordContent } from '@/components/reui/blocks/sidebar-07/record-content';
import type { ShellPreviewData } from '@/components/reui/blocks/sidebar-07/shell-data';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';

// 應用組合「外框」（#1222、ADR-0119）：整頁就是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx）。
// 後台外框在這一頁讓出位置（src/lib/design-system/official-shell.ts）。
// 頁首照原檔只有側欄開關與麵包屑；標題、狀態與主要動作在內容區的第一列。
// 回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例一樣。

export interface DashboardShellTemplateProps {
  title: string;
  /** 示範的內容。沒有權限時不傳。 */
  data?: ShellPreviewData;
  /** 目前身分看不到這一頁：只顯示原因。 */
  notice?: string;
  account?: AccountActions;
}

export default function DashboardShellTemplate({ title, data, notice, account }: DashboardShellTemplateProps) {
  if (notice || !data) {
    return (
      <PageShell sidebar={EMPTY_SIDEBAR} parent={HOME} title={title} template="shell">
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      </PageShell>
    );
  }
  const sidebar = sidebarFromPreview(data, account);
  const listHref = sidebar.menu.groups.flatMap((group) => group.items).find((item) => item.key === data.selected)?.href ?? HOME.href;
  return (
    <PageShell sidebar={sidebar} parent={{ label: data.list, href: listHref }} title={data.record} template="shell">
      <p className="sr-only">{data.description}</p>
      <RecordContent data={data} />
    </PageShell>
  );
}
