import { EMPTY_SIDEBAR, HOME, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import { RecordContent } from '@/components/reui/blocks/sidebar-07/record-content';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import type { ShellTemplateProps } from './ShellTemplate';

// 應用組合「外框」的 ReUI 版（#1222、ADR-0119）：整頁就是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx），
// 不是放在後台外框裡的縮小示範。後台外框在這一頁讓出位置（src/lib/design-system/official-shell.ts）。
// 頁首照原檔只有側欄開關與麵包屑；標題、狀態與主要動作在內容區的第一列。
// 展示站的尺寸切換與回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例一樣。尺寸在設計系統的總覽切換。
export default function DashboardShellTemplate({ title, previews, notice, account }: ShellTemplateProps & { account?: AccountActions }) {
  const [data] = previews;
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
