import type { SingleGalleryItem, SingleRow, SingleSection, SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { CATALOG, GROUP_LABEL, GUARD_PLAIN, GUARD_WHEN, catalogEntry, guardSource, type CatalogEntry, type CatalogGroup } from './catalog';

// 設計系統展示站（#1132）的總覽與元件頁：把展示站清單（catalog.ts）換成單欄版型展示變體的資料。畫面上的字都在這個檔與 catalog.ts。
// 元件的範例本身是真的元件，在 src/components/reui/showcase/specimens.tsx；這裡只指定要放哪一段。

export const SHOWCASE_HREF = DESIGN_SYSTEM_HREF;
export const TOKENS_HREF = `${SHOWCASE_HREF}/tokens`;
export const componentHref = (id: string) => `${SHOWCASE_HREF}/components/${id}`;

/** 還沒寫的段落。 */
export const LATER = '第二批補上';

const CRUMB = { label: NAV_LABEL.designSystem, href: SHOWCASE_HREF };
const THEME_FILE = 'src/components/reui/theme-linear.css';
const BASE_GROUPS: readonly CatalogGroup[] = ['form', 'layout', 'navigation', 'overlay', 'feedback', 'display'];

/** 畫面上的名稱：中文名稱。程式裡的名稱不放在畫面上。 */
const entryTitle = (e: CatalogEntry) => e.label ?? e.name;
const later = (): SingleRow[] => [{ id: 'later', label: LATER }];
const lines = (id: string, items: readonly string[] | undefined): SingleRow[] => (items?.length ? items.map((text, i) => ({ id: `${id}-${i}`, label: text })) : []);

/** 總覽的一張卡片：元件卡片上是它的真實範例，版型卡片連到示範頁。 */
function card(e: CatalogEntry): SingleGalleryItem {
  if (e.layer === 'templates') return { id: e.id, title: entryTitle(e), description: e.summary, href: e.demo ?? SHOWCASE_HREF };
  return { id: e.id, title: entryTitle(e), description: e.summary, href: componentHref(e.id), specimen: e.id };
}

export function overviewView(): SingleTemplateProps {
  const base = CATALOG.filter((e) => e.layer === 'ui');
  const patterns = CATALOG.filter((e) => e.layer === 'patterns');
  const templates = CATALOG.filter((e) => e.layer === 'templates' && e.demo);
  const templateParts = CATALOG.filter((e) => e.layer === 'templates' && !e.demo);
  const sections: SingleSection[] = [
    {
      id: 'layers',
      title: '四層架構',
      rows: [
        { id: 'tokens', label: '代號', description: '顏色、字級、間距、圓角與高度。整個後台只有一份，品牌色在這裡調整。', value: { kind: 'link', href: TOKENS_HREF, text: '查看' } },
        { id: 'base', label: '基礎元件', description: '按鈕、輸入框、表格等，來自公開的元件庫（ReUI 與 shadcn/ui），原樣使用不改寫。', value: { kind: 'link', href: '#single-form', text: '查看' } },
        { id: 'patterns', label: '組合元件', description: '把基礎元件排在一起的固定區塊，至少兩個頁面在用才建立。', value: { kind: 'link', href: '#single-patterns', text: '查看' } },
        { id: 'templates', label: '版型', description: '單欄、列表、資訊頁三種。每一頁選一種版型，只傳資料。', value: { kind: 'link', href: '#single-templates', text: '查看' } },
      ],
    },
    {
      id: 'tokens',
      title: '代號',
      source: guardSource(THEME_FILE, ['G1', 'G2', 'G13']),
      rows: [{ id: 'tokens', label: '顏色、字級、尺寸與品牌色', description: '值直接讀主題檔，畫面上看到的就是後台正在用的值。', value: { kind: 'link', href: TOKENS_HREF, text: '查看' } }],
    },
    ...BASE_GROUPS.map(
      (group): SingleSection => ({
        id: group,
        title: GROUP_LABEL[group],
        source: guardSource('src/components/reui/ui/', ['G3', 'G11']),
        rows: [],
        gallery: base.filter((e) => e.group === group).map(card),
      }),
    ),
    { id: 'patterns', title: GROUP_LABEL.pattern, source: guardSource('src/components/reui/patterns/', ['G1', 'G2', 'G4', 'G15']), rows: [], gallery: patterns.map(card) },
    { id: 'templates', title: GROUP_LABEL.template, source: guardSource('src/components/reui/templates/', ['G1', 'G2', 'G4', 'G6']), rows: [], gallery: templates.map(card) },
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
  const sections: SingleSection[] = [
    { id: 'about', title: '說明', source: guardSource(e.file, e.guards), rows: [{ id: 'summary', label: e.summary }] },
    { id: 'usage', title: '使用時機與禁止事項', rows: usage.length ? usage : later() },
    specimen('example', '範例'),
    specimen('variants', '變體'),
    specimen('sizes', '尺寸'),
    specimen('states', '狀態'),
    { id: 'api', title: '屬性', rows: later() },
    { id: 'a11y', title: '無障礙', rows: e.a11y?.length ? lines('a11y', e.a11y) : later() },
    { id: 'related', title: '相關元件', rows: later() },
  ];
  return { title: entryTitle(e), crumb: CRUMB, variant: 'showcase', sections };
}
