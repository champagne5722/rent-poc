'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { EMPTY_SIDEBAR, HOME, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import type { ShellPreviewData } from '@/components/reui/showcase/ShellPreview';
import { DataTable } from '@/components/reui/blocks/tasks/data-table';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import type { ListTemplateProps } from './ListTemplate';
import { useListOrder } from './use-list-order';

// 應用組合「資料列表」的 ReUI 版（#1222、ADR-0119）：外框是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx），
// 內容照官方的 Tasks 範例：標題加一行說明、工具列、表格、分頁列（原始碼與改動在 blocks/tasks/）。
// 主要動作照 Tasks 放在工具列右端、「顯示欄位」的右邊，不在頁首；用官方的預設大小，和旁邊的「顯示欄位」同高（這組設定的 size="sm" 矮一級）。依據：使用者 2026-12-22「既然找了框架就直接用」。
//   這和後台列表的規則「主要動作在頁首右端」不同，只限這一頁（展示站的應用組合）；產品的列表照舊。
// 展示站的切換（尺寸、勾選方式）與回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例一樣。尺寸在設計系統的總覽切換。
// 和 ListTemplate 吃同一份資料（tables、selection、status），只給設計系統展示站的應用組合用。

export interface DashboardListTemplateProps extends ListTemplateProps {
  /** 官方外框的側欄用外框示範的同一份資料（組織、選單、使用者）。 */
  shell: ShellPreviewData;
  /** 表格上方的標題與一行說明（Tasks 的「Welcome back!」那一塊）。 */
  heading?: { title: string; description: string };
  /** 標題上方的提示（原型的「假資料」標示）。 */
  banner?: ReactNode;
  /** 使用者選單的動作。 */
  account?: AccountActions;
  /** 主要動作改成自己的元件（例如打開對話框的按鈕）。有這一項時不畫 action 的連結。 */
  actionNode?: ReactNode;
}

export default function DashboardListTemplate({ title, action, tables = [], selection, status, filterLabel = '搜尋與篩選', notice, shell, heading, banner, account, actionNode: customAction }: DashboardListTemplateProps) {
  const [order, setOrder] = useState<readonly string[]>([]);
  useListOrder(notice || status ? [] : order);
  const actionNode = customAction ?? (action ? (
    <Button asChild>
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : undefined);
  return (
    <PageShell sidebar={notice ? EMPTY_SIDEBAR : sidebarFromPreview(shell, account)} parent={HOME} title={title} template="list">
      {notice || tables.length === 0 ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <div className="@container/main flex flex-1 flex-col gap-8">
          {banner}
          {heading && (
            <div data-slot="page-heading" className="flex flex-col gap-1">
              <h1 className="text-2xl font-semibold tracking-tight">{heading.title}</h1>
              <p className="text-muted-foreground">{heading.description}</p>
            </div>
          )}
          <DataTable tables={tables} label={filterLabel} selection={selection} status={status} onOrderChange={setOrder} action={actionNode} />
        </div>
      )}
    </PageShell>
  );
}
