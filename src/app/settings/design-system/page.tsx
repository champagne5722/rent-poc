import type { Metadata } from 'next';
import DesignSystemOverview from '@/components/design-system-settings/DesignSystemOverview';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 設計系統展示站的總覽（設定 › 設計系統，#1132）。只有平台營運者身分能開啟；權限在伺服器端判斷。
// 這個檔只選主元件並傳資料（G5，路由登記表 src/lib/ui-structure/route-registry.mjs）。
export default async function DesignSystemOverviewPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await openDesignSystem('/settings/design-system');
  return <DesignSystemOverview forbidden={access === 'forbidden'} theme={await dsThemeOf(searchParams)} />;
}
