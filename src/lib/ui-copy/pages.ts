import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import AssetOverviewNext from '@/components/asset-overview/AssetOverviewNext';
import OverviewSkeleton from '@/components/reui/templates/OverviewSkeleton';
import { EMPTY_ASSET_OVERVIEW } from '@/lib/asset-overview/facts';
import { EVERY_CASE_FACTS, ONLY_REGISTRATIONS_FACTS } from '@/lib/asset-overview/facts.fixture';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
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
];
