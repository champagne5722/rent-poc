'use client';

import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import ListTemplate from '@/components/reui/templates/ListTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { LIST_HEADING, demoListComposition, type DemoListParams } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「資料列表」的示範頁（#1222）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
// ReUI 版照 shadcn/ui 官方的 Dashboard 與 Tasks 範例（DashboardListTemplate），每一列都能勾選；Linear 版維持列表版型，勾選用網址切換。
export default function ListComposition({ forbidden = false, params = {}, theme }: { forbidden?: boolean; params?: DemoListParams; theme?: DsTheme }) {
  if (theme === 'reui') {
    const view = demoListComposition({ params, selectable: true });
    // 側欄用外框示範的同一份資料。頁首寫選中的那一項選單，表格上方才是這一頁的標題
    const shell = demoShellView().previews[0];
    return forbidden ? <DashboardListTemplate title={view.title} views={[]} notice={FORBIDDEN_NOTICE} shell={shell} account={ACCOUNT} /> : <DashboardListTemplate {...view} title={shell.list} heading={LIST_HEADING} shell={shell} account={ACCOUNT} />;
  }
  const view = demoListComposition({ params });
  if (forbidden) return <ListTemplate title={view.title} crumb={view.crumb} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <ListTemplate {...view} theme={theme} />;
}
