'use client';

import DashboardShellTemplate from '@/components/reui/templates/DashboardShellTemplate';
import ShellTemplate from '@/components/reui/templates/ShellTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { demoShellView } from '@/lib/design-system/demo-shell';
import type { DemoState } from '@/lib/design-system/demo-state';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「外框」的示範頁（#1132）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
export default function ShellComposition({ forbidden = false, state, theme }: { forbidden?: boolean; state?: DemoState; theme?: DsTheme }) {
  const view = demoShellView(state);
  // ReUI 版整頁就是官方 Dashboard 範例的外框（#1222）；Linear 版維持在後台外框裡畫示範
  if (theme === 'reui') return forbidden ? <DashboardShellTemplate {...view} previews={[]} notice={FORBIDDEN_NOTICE} theme={theme} account={ACCOUNT} /> : <DashboardShellTemplate {...view} theme={theme} account={ACCOUNT} />;
  if (forbidden) return <ShellTemplate {...view} previews={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <ShellTemplate {...view} theme={theme} />;
}
