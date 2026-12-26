'use client';

import DashboardShellTemplate from '@/components/reui/templates/DashboardShellTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { demoShellView } from '@/lib/design-system/demo-shell';
import type { DemoState } from '@/lib/design-system/demo-state';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「外框」的示範頁（#1132、#1222）：固定的示範資料，從設計系統總覽連過來。整頁就是官方外框。只選版型並傳資料（G5）。
export default function ShellComposition({ forbidden = false, state }: { forbidden?: boolean; state?: DemoState }) {
  const { title, data } = demoShellView(state);
  return forbidden ? <DashboardShellTemplate title={title} notice={FORBIDDEN_NOTICE} account={ACCOUNT} /> : <DashboardShellTemplate title={title} data={data} account={ACCOUNT} />;
}
