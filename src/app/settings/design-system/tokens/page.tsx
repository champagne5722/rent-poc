import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import DesignSystemSettings from '@/components/design-system-settings/DesignSystemSettings';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { loadDesignSystem, type DesignSystemLoad } from '@/lib/design-system/load';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 設計系統的代號頁（設定 › 設計系統 › 代號，#1132）：顏色、字級、尺寸與品牌色。只有平台營運者身分能開啟；權限在伺服器端判斷（loadDesignSystem 與 /api/settings/design-system）。
// 資料在 server component 載入：主題檔的值與已存的品牌色。DesignSystemSettings 只選版型、管存檔。
export default async function DesignSystemPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const theme = await dsThemeOf(searchParams);
  let result: DesignSystemLoad;
  try {
    result = await loadDesignSystem(theme);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fsettings%2Fdesign-system%2Ftokens');
  }
  if (result.kind === 'forbidden') return <DesignSystemSettings kind="forbidden" theme={theme} />;
  return <DesignSystemSettings vars={result.vars} defaultBrand={result.defaultBrand} saved={result.override} surfaces={result.surfaces} theme={theme} />;
}
