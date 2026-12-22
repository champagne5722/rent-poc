'use client';

import { useState } from 'react';
import Link from 'next/link';
import { DataTable } from '@/components/reui/blocks/dashboard-01/data-table';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import type { ListTemplateProps } from './ListTemplate';
import ModeSwitch from './ModeSwitch';
import PageFrame from './PageFrame';
import { useListOrder } from './use-list-order';

// 應用組合「資料列表」的 ReUI 版（#1222）：表格、分頁籤、分頁列用 shadcn/ui 官方 dashboard-01 的 data-table，
// 搜尋與複選篩選用 Tasks 的工具列（原始碼與改動在 src/components/reui/blocks/）。
// 頁首、主要動作（至多一個，在頁首右端）與「第 n／共 m」的順序照列表版型（ListTemplate）。
// 內容區的外層照 dashboard-01 的 page.tsx：@container/main，上下 py-4 md:py-6，區塊之間 gap-4 md:gap-6。
// 和 ListTemplate 吃同一份資料（tables、selection、status、modes），只給設計系統展示站的應用組合用。

export default function DashboardListTemplate({ title, crumb, action, tables = [], selection, status, modes, filterLabel = '搜尋與篩選', notice, theme }: ListTemplateProps) {
  const [order, setOrder] = useState<readonly string[]>([]);
  useListOrder(notice || status ? [] : order);
  const actionNode = action ? (
    <Button asChild size="lg">
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : undefined;
  return (
    <PageFrame template="list" title={title} breadcrumb={crumb} tools={modes && !notice ? <ModeSwitch {...modes} /> : undefined} action={actionNode} theme={theme}>
      {crumb && <h1 className="sr-only">{title}</h1>}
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
            <DataTable key={selection ? 'multi' : 'single'} tables={tables} label={filterLabel} selection={selection} status={status} onOrderChange={setOrder} />
          </div>
        </div>
      )}
    </PageFrame>
  );
}
