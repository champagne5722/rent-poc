'use client';

import { useState } from 'react';
import Link from 'next/link';
import { DashboardShell, sidebarFromPreview } from '@/components/reui/blocks/dashboard-01/dashboard-shell';
import type { AccountActions } from '@/components/reui/blocks/dashboard-01/nav-user';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { DataTable } from '@/components/reui/blocks/dashboard-01/data-table';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import type { ListTemplateProps } from './ListTemplate';
import { useListOrder } from './use-list-order';

// 應用組合「資料列表」的 ReUI 版（#1222）：外框照 shadcn/ui 官方的 Dashboard 範例（blocks/dashboard-01/dashboard-shell.tsx），
// 內容照官方的 Tasks 範例：標題加一行說明、工具列、白底表頭的表格、分頁列（原始碼與改動在 src/components/reui/blocks/）。
// 主要動作照 Tasks 放在工具列右端、「顯示欄位」的右邊（size="sm"），不在頁首。依據：使用者 2026-12-22「既然找了框架就直接用」。
//   這和後台列表的規則「主要動作在頁首右端」不同，只限這一頁（展示站的應用組合）；產品的列表照舊。
// 內容的左右留白用 Dashboard 的 lg:px-6，不用 Tasks 的 p-8：Tasks 範例圖沒有外框，放進外框後要和頁首的標題同一條左緣。
// 展示站的切換（尺寸、勾選方式）與回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例圖一樣。尺寸在設計系統的總覽切換。
// 和 ListTemplate 吃同一份資料（tables、selection、status），只給設計系統展示站的應用組合用。

export interface DashboardListTemplateProps extends ListTemplateProps {
  /** 官方外框的側欄用外框示範的同一份資料（組織、選單、使用者）。 */
  shell: ShellPreviewData;
  /** 表格上方的標題與一行說明（Tasks 的「Welcome back!」那一塊）。 */
  heading?: { title: string; description: string };
  /** 使用者選單的動作。 */
  account?: AccountActions;
}

export default function DashboardListTemplate({ title, action, tables = [], selection, status, filterLabel = '搜尋與篩選', notice, shell, heading, account }: DashboardListTemplateProps) {
  const [order, setOrder] = useState<readonly string[]>([]);
  useListOrder(notice || status ? [] : order);
  const actionNode = action ? (
    <Button asChild size="sm">
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : undefined;
  return (
    <DashboardShell sidebar={sidebarFromPreview(shell, account)} title={title} template="list">
      {notice || tables.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="@container/main flex flex-1 flex-col gap-2">
          <div className="flex flex-col gap-8 py-4 md:py-6">
            {heading && (
              <div data-slot="list-heading" className="flex flex-col gap-1 px-4 lg:px-6">
                <h2 className="text-2xl font-semibold tracking-tight">{heading.title}</h2>
                <p className="text-muted-foreground">{heading.description}</p>
              </div>
            )}
            <DataTable tables={tables} label={filterLabel} selection={selection} status={status} onOrderChange={setOrder} action={actionNode} />
          </div>
        </div>
      )}
    </DashboardShell>
  );
}
