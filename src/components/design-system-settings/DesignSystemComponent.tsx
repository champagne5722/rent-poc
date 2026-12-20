'use client';

import SingleTemplate from '@/components/reui/templates/SingleTemplate';
import type { DsTheme } from '@/lib/design-system/ds-theme';
import { FORBIDDEN_NOTICE } from '@/lib/design-system/view';
import { componentView } from '@/lib/design-system/showcase-view';
import { NAV_LABEL } from '@/lib/nav/labels';

// 設計系統展示站的元件頁（#1132）：說明、使用時機與禁止事項、範例、變體、尺寸、狀態、屬性、無障礙。範例是頁面實際在用的同一份元件。
// 這個檔只選版型並傳資料（G5）。找不到的代號由頁面檔回 404。
export default function DesignSystemComponent({ id, forbidden = false, theme }: { id: string; forbidden?: boolean; theme?: DsTheme }) {
  const view = forbidden ? null : componentView(id);
  if (!view) return <SingleTemplate title={NAV_LABEL.designSystem} variant="showcase" sections={[]} notice={FORBIDDEN_NOTICE} theme={theme} />;
  return <SingleTemplate {...view} theme={theme} />;
}
