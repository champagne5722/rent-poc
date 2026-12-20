import type { SingleRow, SingleSection, SingleTemplateProps } from '@/components/reui/templates/SingleTemplate';
import { NAV_LABEL } from '@/lib/nav/labels';
import { DESIGN_SYSTEM_HREF } from '@/lib/nav/design-system';
import { CATALOG, GROUP_LABEL, GUARD_TEXT, catalogEntry, type CatalogEntry, type CatalogGroup } from './catalog';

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

const entryTitle = (e: CatalogEntry) => (e.label ? `${e.label} ${e.name}` : e.name);
const later = (): SingleRow[] => [{ id: 'later', label: LATER }];
const lines = (id: string, items: readonly string[] | undefined): SingleRow[] => (items?.length ? items.map((text, i) => ({ id: `${id}-${i}`, label: text })) : []);

function entryRow(e: CatalogEntry): SingleRow {
  const href = e.layer === 'templates' ? e.demo : componentHref(e.id);
  return { id: e.id, label: entryTitle(e), description: e.summary, value: href ? { kind: 'link', href, text: e.layer === 'templates' ? '打開示範頁' : '查看' } : undefined };
}

export function overviewView(): SingleTemplateProps {
  const base = CATALOG.filter((e) => e.layer === 'ui');
  const patterns = CATALOG.filter((e) => e.layer === 'patterns');
  const templates = CATALOG.filter((e) => e.layer === 'templates');
  const sections: SingleSection[] = [
    {
      id: 'layers',
      title: '四層架構',
      rows: [
        { id: 'tokens', label: '代號', description: '顏色、字級、間距、圓角與高度。整個後台只有一份，品牌色在這裡調整。', value: { kind: 'link', href: TOKENS_HREF, text: '查看' } },
        { id: 'base', label: '基礎元件', description: '按鈕、輸入框、表格等，來自 ReUI 與 shadcn/ui，原樣使用不改寫。', value: { kind: 'link', href: '#single-form', text: '查看' } },
        { id: 'patterns', label: '組合元件', description: '把基礎元件排在一起的固定區塊，至少兩個頁面在用才建立。', value: { kind: 'link', href: '#single-patterns', text: '查看' } },
        { id: 'templates', label: '版型', description: '單欄、列表、資訊頁三種。每一頁選一種版型，只傳資料。', value: { kind: 'link', href: '#single-templates', text: '查看' } },
      ],
    },
    {
      id: 'tokens',
      title: '代號',
      source: { file: THEME_FILE, guards: ['G1', 'G2', 'G13'] },
      rows: [{ id: 'tokens', label: '顏色、字級、尺寸與品牌色', description: '值直接讀主題檔，畫面上看到的就是後台正在用的值。', value: { kind: 'link', href: TOKENS_HREF, text: '查看' } }],
    },
    ...BASE_GROUPS.map(
      (group): SingleSection => ({
        id: group,
        title: GROUP_LABEL[group],
        source: { file: 'src/components/reui/ui/', guards: ['G3', 'G11'] },
        rows: base.filter((e) => e.group === group).map(entryRow),
      }),
    ),
    { id: 'patterns', title: GROUP_LABEL.pattern, source: { file: 'src/components/reui/patterns/', guards: ['G1', 'G2', 'G4', 'G15'] }, rows: patterns.map(entryRow) },
    { id: 'templates', title: GROUP_LABEL.template, source: { file: 'src/components/reui/templates/', guards: ['G1', 'G2', 'G4', 'G6'] }, rows: templates.map(entryRow) },
    { id: 'guards', title: '檢查', rows: Object.entries(GUARD_TEXT).map(([id, text]) => ({ id, label: id, description: text })) },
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
    { id: 'about', title: '說明', source: { file: e.file, guards: e.guards }, rows: [{ id: 'summary', label: e.summary }] },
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
