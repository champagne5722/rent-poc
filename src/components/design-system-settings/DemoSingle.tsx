'use client';

import SingleTemplate from '@/components/reui/templates/SingleTemplate';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { demoSingleView } from '@/lib/design-system/demo-views';

// 單欄版型的示範頁（#1132）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
export default function DemoSingle({ forbidden = false, theme }: { forbidden?: boolean; theme?: DsTheme }) {
  const view = demoSingleView();
  if (forbidden) return <SingleTemplate title={view.title} variant="settings" sections={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <SingleTemplate {...view} theme={theme} />;
}
