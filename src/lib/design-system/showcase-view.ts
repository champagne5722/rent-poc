import type { SingleGalleryItem, SingleRow, SingleSection, SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { CATALOG, COMPOSITIONS, PROTOTYPES, GROUP_LABEL, GUARD_PLAIN, GUARD_WHEN, catalogEntry, type CatalogEntry, type CatalogGroup } from './catalog';

// 設計系統展示站（#1132）的總覽與元件頁：把展示站清單（catalog.ts）換成單欄版型展示變體的資料。畫面上的字都在這個檔與 catalog.ts。
// 元件的範例本身是真的元件，在 src/components/reui/showcase/specimens.tsx；這裡只指定要放哪一段。

export const SHOWCASE_HREF = DESIGN_SYSTEM_HREF;
export const TOKENS_HREF = `${SHOWCASE_HREF}/tokens`;
export const componentHref = (id: string) => `${SHOWCASE_HREF}/components/${id}`;

const CRUMB = { label: NAV_LABEL.designSystem, href: SHOWCASE_HREF };
const BASE_GROUPS: readonly CatalogGroup[] = ['form', 'layout', 'navigation', 'overlay', 'feedback', 'display'];

/** 畫面上的名稱：中文名稱。程式裡的名稱不放在畫面上。 */
const entryTitle = (e: CatalogEntry) => e.label ?? e.name;
const lines = (id: string, items: readonly string[] | undefined): SingleRow[] => (items?.length ? items.map((text, i) => ({ id: `${id}-${i}`, label: text })) : []);

/** 總覽的一張卡片：元件卡片上是它的真實範例，版型卡片連到示範頁。 */
function card(e: CatalogEntry): SingleGalleryItem {
  if (e.layer === 'templates') return { id: e.id, title: entryTitle(e), description: e.summary, href: e.demo ?? SHOWCASE_HREF };
  return { id: e.id, title: entryTitle(e), description: e.summary, href: componentHref(e.id), specimen: e.id, usage: e.use?.[0] };
}

export function overviewView(): SingleTemplateProps {
  const base = CATALOG.filter((e) => e.layer === 'ui');
  const patterns = CATALOG.filter((e) => e.layer === 'patterns');
  const templates = CATALOG.filter((e) => e.layer === 'templates' && e.demo);
  const templateParts = CATALOG.filter((e) => e.layer === 'templates' && !e.demo && !e.hidden);
  const sections: SingleSection[] = [
    {
      id: 'layers',
      title: '四層架構',
      rows: [
        { id: 'tokens', label: '設計變數（Design Token）', description: '幫顏色、字級、間距取好名字並集中在一處，改一處整個系統跟著變。品牌色也在這裡調整。', value: { kind: 'link', href: TOKENS_HREF, text: '查看' } },
        { id: 'base', label: '基礎元件', description: '按鈕、輸入框、表格等，來自公開的元件庫（ReUI 與 shadcn/ui），原樣使用不改寫。', value: { kind: 'link', href: '#single-form', text: '查看' } },
        { id: 'patterns', label: '組合元件', description: '把基礎元件排在一起的固定區塊，至少兩個頁面在用才建立。', value: { kind: 'link', href: '#single-patterns', text: '查看' } },
        { id: 'templates', label: '版型', description: '單欄、列表、資訊頁三種。每一頁選一種版型，只傳資料。', value: { kind: 'link', href: '#single-templates', text: '查看' } },
      ],
    },
    ...BASE_GROUPS.map(
      (group): SingleSection => ({
        id: group,
        title: GROUP_LABEL[group],
        rows: [],
        gallery: base.filter((e) => e.group === group).map(card),
      }),
    ),
    { id: 'patterns', title: GROUP_LABEL.pattern, rows: [], gallery: patterns.map(card) },
    { id: 'templates', title: GROUP_LABEL.template, rows: [], gallery: templates.map(card) },
    { id: 'compositions', title: '應用組合', rows: [], gallery: COMPOSITIONS.map((c) => ({ id: c.id, title: c.label, description: c.summary, href: c.href })) },
    { id: 'prototypes', title: '原型', rows: [], gallery: PROTOTYPES.map((c) => ({ id: c.id, title: c.label, description: c.summary, href: c.href })) },
    { id: 'template-parts', title: '版型的共用部分', rows: templateParts.map((e) => ({ id: e.id, label: entryTitle(e), description: e.summary })) },
    { id: 'guards', title: '自動檢查', rows: Object.entries(GUARD_PLAIN).map(([id, text]) => ({ id, label: text, description: GUARD_WHEN[id] })) },
  ];
  return { title: NAV_LABEL.designSystem, variant: 'showcase', sections };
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
