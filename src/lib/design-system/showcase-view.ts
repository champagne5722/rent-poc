import type { SingleRow, SingleSection, SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import type { ListTableData } from '@/components/reui/templates/list-table';
import { NAV_LABEL } from '@/lib/nav/labels';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { COMPOSITIONS, PROTOTYPES, catalogEntry, type CatalogEntry } from './catalog';

// 設計系統展示站（#1132）的總覽與元件頁的資料，清單在 catalog.ts。總覽是官方外觀的列表；元件頁是舊版的展示頁，用單欄版型。畫面上的字都在這個檔與 catalog.ts。
// 元件的範例本身是真的元件，在 src/components/reui/showcase/specimens.tsx；這裡只指定要放哪一段。

export const SHOWCASE_HREF = DESIGN_SYSTEM_HREF;
export const TOKENS_HREF = `${SHOWCASE_HREF}/tokens`;
export const componentHref = (id: string) => `${SHOWCASE_HREF}/components/${id}`;

const CRUMB = { label: NAV_LABEL.designSystem, href: SHOWCASE_HREF };
/** 畫面上的名稱：中文名稱。程式裡的名稱不放在畫面上。 */
const entryTitle = (e: CatalogEntry) => e.label ?? e.name;
const lines = (id: string, items: readonly string[] | undefined): SingleRow[] => (items?.length ? items.map((text, i) => ({ id: `${id}-${i}`, label: text })) : []);

/** 總覽的標題與一行說明。 */
export const OVERVIEW_HEADING = { title: NAV_LABEL.designSystem, description: '新畫面照這裡的示範與原型做。點一列打開那一頁。' } as const;

const SHOWN = [...COMPOSITIONS, ...PROTOTYPES];

/**
 * 總覽的表格（#1633）：只列現行官方外觀的示範與原型。
 * 舊版的展示頁（代號、元件頁、三種版型）不列，網址與檔案保留到舊後台頁刪完（ADR-0121）。
 */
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

/** 元件頁。版型沒有元件頁（它們有示範頁），不存在的代號回 null。 */
export function componentView(id: string): SingleTemplateProps | null {
  const e = catalogEntry(id);
  if (!e || e.layer === 'templates') return null;
  const usage = [...lines('use', e.use), ...lines('avoid', e.avoid)];
  const specimen = (part: 'example' | 'variants' | 'sizes' | 'states', title: string): SingleSection => ({ id: part, title, rows: [], specimen: { id: e.id, part } });
  // 沒有內容的段落不顯示（範例、變體、尺寸、狀態由版型在沒有範例時略過）
  const sections: SingleSection[] = [
    { id: 'about', title: '說明', rows: [{ id: 'summary', label: e.summary }] },
    ...(usage.length ? [{ id: 'usage', title: '使用時機與禁止事項', rows: usage }] : []),
    specimen('example', '範例'),
    specimen('variants', '變體'),
    specimen('sizes', '尺寸'),
    specimen('states', '狀態'),
    ...(e.a11y?.length ? [{ id: 'a11y', title: '無障礙', rows: lines('a11y', e.a11y) }] : []),
  ];
  return { title: entryTitle(e), crumb: CRUMB, variant: 'showcase', sections };
}
