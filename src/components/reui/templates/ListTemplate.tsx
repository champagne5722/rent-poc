'use client';

import { useState, type ReactNode } from 'react';
import Link from 'next/link';
import { Button } from '@/components/reui/ui/button';
import { Empty, EmptyDescription, EmptyHeader } from '@/components/reui/ui/empty';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/reui/ui/tabs';
import FilterBar from '@/components/reui/patterns/FilterBar';
import ListRow, { type ListRowData } from '@/components/reui/patterns/ListRow';
import RowGroup from '@/components/reui/patterns/RowGroup';
import PageFrame from './PageFrame';
import { useListOrder } from './use-list-order';

// 版型：列表（#1130、#1128 第三節）。用在列表、收件、我的待辦。
// 區域固定：頁首列（頁面名稱，主要動作在右端，至多一個）、篩選列、一個捲動的列表。沒有右欄。
// 篩選列以外沒有可填元素（G8）。列是連到詳情的連結，點一列網址換成詳情，不開對話框（G16）。
// 頁面只傳資料：views 是檢視分頁，每個分頁有自己的列與空狀態說明。外觀只在這裡、組合元件與主題檔決定。
// 列表把目前分頁的列的順序存在這個瀏覽器分頁（rememberListOrder），詳情頁（資訊頁版型）據此顯示「第 n／共 m」與上一筆、下一筆（#1131，G18）。
// 只有還沒換成官方外觀的審核台用它。新的列表用 DashboardListTemplate。
// 沒有權限看這一頁時傳 notice，只顯示原因，不顯示篩選列與列表。
// 元件來源：shadcn/ui 的 Tabs（檢視分頁）、Button（主要動作）、Empty（空狀態），加組合元件 FilterBar、RowGroup、ListRow。

export type { ListRowData };

export interface ListView {
  id: string;
  label: string;
  rows: readonly ListRowData[];
  /** 這個分頁沒有列的時候，寫原因與接下來會發生什麼。 */
  emptyText: string;
}

export interface ListTemplateProps {
  /** 頁面名稱，和側欄的名稱相同。 */
  title: string;
  /** 主要動作，只在這一頁能建立東西時才傳。 */
  action?: { label: string; href: string };
  views: readonly ListView[];
  /** 篩選列給報讀器的名稱。 */
  filterLabel?: string;
  /** 目前身分看不到這一頁：只顯示原因。 */
  notice?: string;
}

/** 一個檢視的列，或沒有列時的空狀態。 */
function ViewBody({ view }: { view: ListView }) {
  return view.rows.length === 0 ? (
    <Empty>
      <EmptyHeader>
        <EmptyDescription>{view.emptyText}</EmptyDescription>
      </EmptyHeader>
    </Empty>
  ) : (
    <RowGroup label={view.label}>
      {view.rows.map((row) => (
        <ListRow key={row.id} row={row} />
      ))}
    </RowGroup>
  );
}

/**
 * 篩選列的檢視分頁與它控制的列表。列表放在分頁的內容區（TabsContent），選中的分頁的 aria-controls 才指得到它（axe 的 aria-valid-attr-value，#1132）。
 * 只有一個檢視時沒有分頁。
 */
function ViewTabs({ views, view, label, onChange }: { views: readonly ListView[]; view: ListView; label: string; onChange: (id: string) => void }) {
  if (views.length < 2) return <ViewBody view={view} />;
  return (
    <Tabs value={view.id} onValueChange={onChange} className="gap-0">
      <FilterBar label={label}>
        <TabsList aria-label={label}>
          {views.map((v) => (
            <TabsTrigger key={v.id} value={v.id} className="px-3">
              {v.label}
              <span className="text-muted-foreground tabular-nums">{v.rows.length}</span>
            </TabsTrigger>
          ))}
        </TabsList>
      </FilterBar>
      {views.map((v) => (
        <TabsContent key={v.id} value={v.id}>
          <ViewBody view={v} />
        </TabsContent>
      ))}
    </Tabs>
  );
}

export default function ListTemplate({ title, action, views, filterLabel = '檢視', notice }: ListTemplateProps) {
  const [viewId, setViewId] = useState(views[0]?.id ?? '');
  const view = views.find((v) => v.id === viewId) ?? views[0];
  const order = notice || !view ? [] : view.rows.flatMap((row) => (row.href ? [row.href] : []));
  useListOrder(order);
  const actionNode: ReactNode = action ? (
    <Button asChild>
      <Link href={action.href}>{action.label}</Link>
    </Button>
  ) : null;

  return (
    <PageFrame template="list" title={title} action={actionNode}>
      {notice || !view ? (
        <Empty>
          <EmptyHeader>
            <EmptyDescription>{notice ?? ''}</EmptyDescription>
          </EmptyHeader>
        </Empty>
      ) : (
        <ViewTabs views={views} view={view} label={filterLabel} onChange={setViewId} />
      )}
    </PageFrame>
  );
}
