'use client';

import { useState } from 'react';
import Link from 'next/link';
import { DashboardShell, sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { DataTable } from '@/components/reui/blocks/dashboard-01/data-table';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import type { ListTemplateProps } from './ListTemplate';
import ShowcaseBar from './ShowcaseBar';
import { useListOrder } from './use-list-order';

// 應用組合「資料列表」的 ReUI 版（#1222）：整頁是 shadcn/ui 官方 dashboard-01 的外框（blocks/dashboard-01/dashboard-shell.tsx），
// 表格、分頁籤、分頁列用 dashboard-01 的 data-table，搜尋與複選篩選用 Tasks 的工具列（原始碼與改動在 src/components/reui/blocks/）。
// 主要動作照 Tasks 放在工具列右端、「顯示欄位」的右邊（size="sm"），不在頁首。依據：使用者 2026-12-22「既然找了框架就直接用」。
//   這和後台列表的規則「主要動作在頁首右端」不同，只限這一頁（展示站的應用組合）；產品的列表照舊。
// 內容區的外層照 dashboard-01 的 page.tsx：@container/main，上下 py-4 md:py-6，區塊之間 gap-4 md:gap-6。
// 勾選方式與尺寸的切換、回設計系統的路在內容最下面（ShowcaseBar），頁首只有標題。
// 和 ListTemplate 吃同一份資料（tables、selection、status、modes），只給設計系統展示站的應用組合用。

export interface DashboardListTemplateProps extends ListTemplateProps {
  /** 官方外框的側欄用外框示範的同一份資料（組織、選單、使用者）。 */
  shell: ShellPreviewData;
}

export default function DashboardListTemplate({ title, crumb, action, tables = [], selection, status, modes, filterLabel = '搜尋與篩選', notice, shell }: DashboardListTemplateProps) {
  const [order, setOrder] = useState<readonly string[]>([]);
  useListOrder(notice || status ? [] : order);
  const actionNode = action ? (
    <Button asChild size="sm">
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : undefined;
  const bar = crumb ? <ShowcaseBar title={title} crumb={crumb} theme="reui" modes={notice ? undefined : modes} /> : undefined;
  return (
    <DashboardShell sidebar={sidebarFromPreview(shell)} title={title} template="list" footer={bar}>
      {notice || tables.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="@container/main flex flex-1 flex-col gap-2">
          <div className="flex flex-col gap-4 py-4 md:gap-6 md:py-6">
            {/* 勾選方式不同時重新開始，上一種的選取不留下 */}
            <DataTable key={selection ? 'multi' : 'single'} tables={tables} label={filterLabel} selection={selection} status={status} onOrderChange={setOrder} action={actionNode} />
          </div>
        </div>
      )}
    </DashboardShell>
  );
}
