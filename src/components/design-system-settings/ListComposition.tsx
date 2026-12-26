'use client';

import DashboardListTemplate from '@/components/reui/templates/DashboardListTemplate';
import { ACCOUNT } from '@/lib/design-system/demo-account';
import { LIST_HEADING, demoListComposition, type DemoListParams } from '@/lib/design-system/demo-list';
import { demoShellView } from '@/lib/design-system/demo-shell';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';

// 應用組合「資料列表」的示範頁（#1222）：固定的示範資料，從設計系統總覽連過來。只選版型並傳資料（G5）。
// 照 shadcn/ui 官方的 Dashboard 與 Tasks 範例（DashboardListTemplate），每一列都能勾選。
export default function ListComposition({ forbidden = false, params = {} }: { forbidden?: boolean; params?: DemoListParams }) {
  const view = demoListComposition({ params });
  // 側欄用外框示範的同一份資料。頁首寫選中的那一項選單，表格上方才是這一頁的標題
  const shell = demoShellView().data;
  return forbidden ? <DashboardListTemplate title={view.title} notice={FORBIDDEN_NOTICE} shell={shell} account={ACCOUNT} /> : <DashboardListTemplate {...view} title={shell.list} heading={LIST_HEADING} shell={shell} account={ACCOUNT} />;
}
