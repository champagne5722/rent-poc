'use client';

import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import ListTemplate from '@/components/reui/templates/ListTemplate';
import { demoListComposition, type DemoListParams } from '@/lib/design-system/demo-list';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「資料列表」的示範頁（#1222）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
// ReUI 版用 shadcn/ui 官方 dashboard-01 的資料表加 Tasks 的工具列（DashboardListTemplate）；Linear 版維持列表版型。
export default function ListComposition({ forbidden = false, params = {}, theme }: { forbidden?: boolean; params?: DemoListParams; theme?: DsTheme }) {
  const view = demoListComposition({ params });
  if (forbidden) return <ListTemplate title={view.title} crumb={view.crumb} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  if (theme === 'reui') return <DashboardListTemplate {...view} theme={theme} />;
  return <ListTemplate {...view} theme={theme} />;
}
