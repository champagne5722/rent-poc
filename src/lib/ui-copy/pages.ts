import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AssetOverviewNext from '@/components/asset-overview/AssetOverviewNext';
import OverviewSkeleton from '@/components/reui/templates/OverviewSkeleton';
import SettingsTemplate from '@/components/reui/templates/SettingsTemplate';
import { EMPTY_ASSET_OVERVIEW } from '@/lib/asset-overview/facts';
import { EVERY_CASE_FACTS, ONLY_REGISTRATIONS_FACTS } from '@/lib/asset-overview/facts.fixture';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import { BRAND_MESSAGE, type Hex } from '@/lib/design-system/brand';
import { brandSurfacesOf, defaultBrandOf, loadThemeVars } from '@/lib/design-system/theme-source';
import { designSystemView, type DesignSystemViewState } from '@/lib/design-system/view';
import { NAV_LABEL } from '@/lib/nav/labels';

// 受文字檢查的頁面。只給測試用。
// 新的頁面改用頁面範本（加進 eslint.config.mjs 的 designSystemPages）後，在這裡加一筆；沒加的話 registry.guard.test.ts 會失敗。
//   covers       這一頁在 designSystemPages 裡的 glob：頁面檔與主元件
//   copySources  頁面檔與範本以外，產生這一頁文字的原始檔（例如 view.ts）。禁用詞的檢查會掃它們
//   renders      這一頁的各種畫面。用示範資料，加上把每一種寫法都走到的資料；畫面上的每一段字都要在 terms.json 有登記

export interface CopyPage {
  name: string;
  covers: readonly string[];
  copySources: readonly string[];
  renders: () => { name: string; html: string }[];
}

/** 所有頁面範本：每一頁都用，所以每一頁的禁用詞檢查都掃。 */
export const TEMPLATE_DIR = 'src/components/reui/templates';

const TODAY = '2026-12-20';

/** 設計系統設定頁的一種畫面：值讀真的主題檔，狀態由參數決定。 */
function designSystemHtml(saved: Hex | null, state: Partial<DesignSystemViewState> = {}): string {
  const vars = loadThemeVars();
  const defaultBrand = defaultBrandOf(vars);
  const effective = saved ?? defaultBrand;
  const noop = () => undefined;
  const view = designSystemView(
    { vars, defaultBrand, saved, surfaces: brandSurfacesOf(vars) },
    { input: effective, lastValid: effective, busy: false, ...state },
    { onInput: noop, onSave: noop, onReset: noop },
  );
  return renderToStaticMarkup(createElement(SettingsTemplate, view));
}

export const COPY_PAGES: readonly CopyPage[] = [
  {
    name: NAV_LABEL.overview,
    covers: ['src/app/owner/(overview)/*.tsx', 'src/components/asset-overview/*.tsx'],
    copySources: ['src/lib/asset-overview/view.ts', 'src/lib/asset-overview/facts.ts'],
    renders: () => [
      ...DEMO_ASSET_ACCOUNTS.map((a) => ({ name: `示範帳號 ${a.email}`, html: renderToStaticMarkup(createElement(AssetOverviewNext, { overview: demoAssetOverview(a.email, TODAY) })) })),
      { name: '每一種寫法', html: renderToStaticMarkup(createElement(AssetOverviewNext, { overview: EVERY_CASE_FACTS })) },
      { name: '只有登錄申請', html: renderToStaticMarkup(createElement(AssetOverviewNext, { overview: ONLY_REGISTRATIONS_FACTS })) },
      { name: '沒有資產', html: renderToStaticMarkup(createElement(AssetOverviewNext, { overview: EMPTY_ASSET_OVERVIEW })) },
      { name: '沒有資產（不是屋主或業者）', html: renderToStaticMarkup(createElement(AssetOverviewNext, { overview: EMPTY_ASSET_OVERVIEW, canHoldAssets: false })) },
      { name: '載入中', html: renderToStaticMarkup(createElement(OverviewSkeleton, { title: NAV_LABEL.overview })) },
    ],
  },
  {
    name: NAV_LABEL.designSystem,
    covers: ['src/app/settings/design-system/*.tsx', 'src/components/design-system-settings/*.tsx'],
    copySources: ['src/lib/design-system/view.ts', 'src/lib/design-system/brand.ts', 'src/components/reui/templates/page-types.ts'],
    renders: () => [
      { name: '預設值', html: designSystemHtml(null) },
      { name: '已存另一個品牌色', html: designSystemHtml('#1f6f5c', { notice: 'saved' }) },
      { name: '還原之後', html: designSystemHtml(null, { notice: 'reset' }) },
      { name: '對比不合格', html: designSystemHtml(null, { input: '#f5d90a' }) },
      { name: '色碼格式不對', html: designSystemHtml(null, { input: '#12' }) },
      { name: '存檔失敗', html: designSystemHtml(null, { input: '#1f6f5c', lastValid: '#1f6f5c', serverError: BRAND_MESSAGE.requestFailed }) },
    ],
  },
];
