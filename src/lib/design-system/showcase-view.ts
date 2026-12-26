import type { ListTableData } from '@/components/reui/templates/list-table';
import { NAV_LABEL } from '@/lib/nav/labels';
import { COMPOSITIONS, PROTOTYPES } from './catalog';

// 設計系統展示站（#1132）的總覽的資料，清單在 catalog.ts。總覽是官方外觀的列表。畫面上的字都在這個檔與 catalog.ts。

/** 總覽的標題與一行說明。 */
export const OVERVIEW_HEADING = { title: NAV_LABEL.designSystem, description: '新畫面照這裡的示範與原型做。點一列打開那一頁。' } as const;

const SHOWN = [...COMPOSITIONS, ...PROTOTYPES];

/** 總覽的表格（#1633）：列出現行官方外觀的示範與原型。品牌色的設定頁不列：它只影響還沒換成官方外觀的後台頁（ADR-0121）。 */
export function overviewTables(): ListTableData[] {
  return [
    {
      id: 'pages',
      label: '全部',
      columns: [
        { key: 'title', label: '名稱', kind: 'title' },
        { key: 'kind', label: '種類', kind: 'text' },
        { key: 'summary', label: '看得到什麼', kind: 'text' },
      ],
      rows: SHOWN.map((page) => ({ id: page.id, href: page.href, values: { title: page.label, kind: page.kind, summary: page.summary } })),
      facets: [{ key: 'kind', label: '種類', options: [...new Set(SHOWN.map((page) => page.kind))] }],
      search: { label: '搜尋示範與原型', placeholder: '搜尋名稱或說明', keys: ['title', 'kind', 'summary'] },
      emptyText: '還沒有示範頁。',
      noMatchText: '沒有符合條件的示範頁。',
    },
  ];
}
