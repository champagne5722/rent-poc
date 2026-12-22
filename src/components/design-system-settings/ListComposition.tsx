'use client';

import { sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import ListTemplate from '@/components/reui/templates/ListTemplate';
import { demoListComposition, type DemoListParams } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「資料列表」的示範頁（#1222）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
// ReUI 版整頁是 shadcn/ui 官方 dashboard-01 的外框，資料表加 Tasks 的工具列（DashboardListTemplate）；Linear 版維持列表版型。
export default function ListComposition({ forbidden = false, params = {}, theme }: { forbidden?: boolean; params?: DemoListParams; theme?: DsTheme }) {
  const view = demoListComposition({ params });
  // ReUI 版整頁就是官方 dashboard-01 的外框（#1222）：側欄用外框示範的同一份資料
  const sidebar = sidebarFromPreview(demoShellView().previews[0]);
  if (theme === 'reui') return forbidden ? <DashboardListTemplate title={view.title} crumb={view.crumb} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} sidebar={sidebar} /> : <DashboardListTemplate {...view} theme={theme} sidebar={sidebar} />;
  if (forbidden) return <ListTemplate title={view.title} crumb={view.crumb} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <ListTemplate {...view} theme={theme} />;
}
