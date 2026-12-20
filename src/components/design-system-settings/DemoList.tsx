'use client';

import ListTemplate from '@/components/reui/templates/ListTemplate';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { demoListView } from '@/lib/design-system/demo-views';

// 列表版型的示範頁（#1132）：固定的示範資料，點一列進資訊頁示範（詳情），頁首的主要動作進資訊頁示範（引導式建立）。只選版型並傳資料（G5）。
export default function DemoList({ forbidden = false, theme }: { forbidden?: boolean; theme?: DsTheme }) {
  const view = demoListView();
  if (forbidden) return <ListTemplate title={view.title} views={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <ListTemplate {...view} theme={theme} />;
}
