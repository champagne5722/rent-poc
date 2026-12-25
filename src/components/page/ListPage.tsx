'use client';

import { Button, Card, Flex, type TableProps } from 'antd';
import EmptyState, { type EmptyStateProps } from './EmptyState';
import FilterBar, { type FilterBarProps } from './FilterBar';
import ListTable, { LIST_PAGE_SIZE } from './ListTable';
import PageHeader, { type PageHeaderProps } from './PageHeader';

// 列表頁版型（MIL-174、ADR-0090、MIL-279）：頁首在容器外，工具列、表格、空狀態、分頁在同一張不加標題的 Card 內。全站的列表頁都用它，版型只有這一種。
// 只組合 antd 的 Card、Table 與 Flex，不覆寫外觀。表格密度、列高與標頭顏色來自 legacy-antd-theme.yaml 的 Table token。
// 沒有常駐說明欄位：說明只放空狀態、欄位提示或動作前的限制（backoffice-ui skill）。
// 要用 render 函式的欄位定義，所以頁面端必須是 client component；資料由 server component 載入後傳進來。
// 表格本身在 ListTable，設定頁的區段共用它（MIL-181）。

export { LIST_PAGE_SIZE };

export interface ListPageProps<T, V extends string = string> {
  /** 頁首。頁面已在別處放頁首（例如分頁的上方）時省略，只畫容器。 */
  header?: PageHeaderProps;
  filter?: FilterBarProps<V>;
  /** 傳給 antd Table 的屬性。size、pagination、locale 由版型決定，不接受。 */
  table: Omit<TableProps<T>, 'size' | 'pagination' | 'locale' | 'title' | 'footer'>;
  /** 完全沒有資料時的空狀態。篩選後沒有結果時，版型自己顯示「清除篩選」。 */
  empty: EmptyStateProps;
}

export default function ListPage<T extends object, V extends string = string>({ header, filter, table, empty }: ListPageProps<T, V>) {
  // 空狀態的動作一律用 default（每個畫面至多一顆 primary），由各頁決定動作內容
  const filteredEmpty = filter?.active ? (
    <EmptyState description="沒有符合篩選條件的資料" action={<Button onClick={filter.onClear}>清除篩選</Button>} />
  ) : (
    <EmptyState {...empty} />
  );

  return (
    <Flex vertical gap="large">
      {header && <PageHeader {...header} />}
      <Card>
        <Flex vertical gap="middle">
          {filter && <FilterBar {...filter} />}
          <ListTable<T> table={table} emptyNode={filteredEmpty} />
        </Flex>
      </Card>
    </Flex>
  );
}
