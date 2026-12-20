'use client';

import SingleTemplate from '@/components/reui/templates/SingleTemplate';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { overviewView } from '@/lib/design-system/showcase-view';
import { NAV_LABEL } from '@/lib/nav/labels';

// 設計系統展示站的總覽（設定 › 設計系統，#1132）：四層架構、代號、每一個元件與三種版型，各連到自己的頁面。
// 這個檔只選版型並傳資料（G5）：內容在 lib/design-system/showcase-view.ts 與 catalog.ts。
export default function DesignSystemOverview({ forbidden = false, theme }: { forbidden?: boolean; theme?: DsTheme }) {
  if (forbidden) return <SingleTemplate title={NAV_LABEL.designSystem} variant="showcase" sections={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <SingleTemplate {...overviewView()} theme={theme} />;
}
