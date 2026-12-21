'use client';

import ListTemplate from '@/components/reui/templates/ListTemplate';
import { contractTables } from '@/lib/design-system/demo-list';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { demoListView } from '@/lib/design-system/demo-views';

// 列表版型的示範頁（#1132）：固定的示範資料，點一列進資訊頁示範（詳情），頁首的主要動作進資訊頁示範（引導式建立）。只選版型並傳資料（G5）。
// ReUI 版是資料表（#1222），Linear 版維持一列一筆。
export default function DemoList({ forbidden = false, theme }: { forbidden?: boolean; theme?: DsTheme }) {
  const view = demoListView();
  if (forbidden) return <ListTemplate title={view.title} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <ListTemplate {...view} tables={theme === 'reui' ? contractTables() : undefined} theme={theme} />;
}
