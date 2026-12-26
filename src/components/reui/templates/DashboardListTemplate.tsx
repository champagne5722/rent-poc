'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import type { AppSidebarData } from '@/components/reui/blocks/sidebar-07/app-sidebar';
import { EMPTY_SIDEBAR, HOME, PageShell, sidebarFromPreview } from '@/components/reui/blocks/sidebar-07/page-shell';
import type { AccountActions } from '@/components/reui/blocks/sidebar-07/nav-user';
import type { ShellPreviewData } from '@/components/reui/blocks/sidebar-07/shell-data';
import { DataTable, type DataTableProps } from '@/components/reui/blocks/tasks/data-table';
import { Button } from '@/components/reui/official/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/official/ui/empty';
import { useListOrder } from './use-list-order';

// 官方外觀的列表頁（#1222、ADR-0119），展示站的應用組合「資料列表」、原型與換成官方外觀的正式頁都用它：外框是官方的 sidebar-07（blocks/sidebar-07/page-shell.tsx），
// 內容照官方的 Tasks 範例：標題加一行說明、工具列、表格、分頁列（原始碼與改動在 blocks/tasks/）。
// 主要動作照 Tasks 放在工具列右端、「顯示欄位」的右邊，不在頁首；用官方的預設大小，和旁邊的「顯示欄位」同高（這組設定的 size="sm" 矮一級）。依據：使用者 2026-12-22「既然找了框架就直接用」。
// 回設計系統的路不放在這一頁：使用者 2026-12-23 要它和官方範例一樣。
// 展示站的應用組合與原型用 shell（示範內容）；
// 換成官方外觀的正式頁（#1392，docs/agents/ui.md 的「正式頁登記使用官方外框」）傳 sidebar 與 parent：真實的選單與登入身分。

export interface DashboardListTemplateProps {
  /** 頁面名稱：麵包屑的最後一段。 */
  title: string;
  /** 主要動作，只在這一頁能建立東西時才傳。 */
  action?: { label: string; href: string };
  /** 資料表。有兩張以上時每張是一個分頁。 */
  tables?: DataTableProps['tables'];
  /** 勾選多筆與批次動作。沒有傳就沒有勾選欄；產品的列表要不要開由使用者決定（docs/ui/list-spec.md）。 */
  selection?: DataTableProps['selection'];
  /** 資料表載入中或讀取失敗。 */
  status?: DataTableProps['status'];
  /** 工具列給報讀器的名稱。 */
  filterLabel?: string;
  /** 目前身分看不到這一頁：只顯示原因。 */
  notice?: string;
  /** 官方外框的側欄用外框示範的同一份資料（組織、選單、使用者）。有 sidebar 時不用。 */
  shell?: ShellPreviewData;
  /** 正式頁的側欄：真實的選單與登入身分。有這一項時不用 shell；沒有權限時也照樣顯示（選單不是資料）。 */
  sidebar?: AppSidebarData;
  /** 麵包屑的第一層。沒有寫是首頁（展示站）。 */
  parent?: { label: string; href: string };
  /** 表格上方的標題與一行說明（Tasks 的「Welcome back!」那一塊）。 */
  heading?: { title: string; description: string };
  /** 標題上方的提示（原型的「假資料」標示）。 */
  banner?: ReactNode;
  /** 使用者選單的動作。 */
  account?: AccountActions;
  /** 主要動作改成自己的元件（例如打開對話框的按鈕）。有這一項時不畫 action 的連結。 */
  actionNode?: ReactNode;
  /** 正式頁記住使用者調過的欄位與排序（存在瀏覽器的這個鍵）。展示站與原型不給。 */
  storageKey?: string;
}

export default function DashboardListTemplate({ title, action, tables = [], selection, status, filterLabel = '搜尋與篩選', notice, shell, sidebar, parent = HOME, heading, banner, account, actionNode: customAction, storageKey }: DashboardListTemplateProps) {
  const [order, setOrder] = useState<readonly string[]>([]);
  useListOrder(notice || status ? [] : order);
  const actionNode = customAction ?? (action ? (
    <Button asChild>
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : undefined);
  return (
    <PageShell sidebar={sidebar ?? (notice || !shell ? EMPTY_SIDEBAR : sidebarFromPreview(shell, account))} parent={parent} title={title} template="list">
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
          <DataTable tables={tables} label={filterLabel} selection={selection} status={status} onOrderChange={setOrder} action={actionNode} storageKey={storageKey} />
        </div>
      )}
    </PageShell>
  );
}
