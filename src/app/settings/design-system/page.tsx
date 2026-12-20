import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import DesignSystemSettings from '@/components/design-system-settings/DesignSystemSettings';
import NoAccess from '@/components/page/NoAccess';
import { loadDesignSystem, type DesignSystemLoad } from '@/lib/design-system/load';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 設計系統（設定 › 設計系統）。只有平台營運者身分能開啟；權限在伺服器端判斷（loadDesignSystem 與 /api/settings/design-system）。
// 資料在 server component 載入：主題檔的變數與已存的品牌色。DesignSystemSettings 只管畫面與存檔。
export default async function DesignSystemPage() {
  let result: DesignSystemLoad;
  try {
    result = await loadDesignSystem();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fsettings%2Fdesign-system');
  }
  if (result.kind === 'forbidden') {
    return <NoAccess title={NAV_LABEL.designSystem} description="只有平台營運者身分能開啟設計系統。" />;
  }
  return <DesignSystemSettings vars={result.vars} defaultBrand={result.defaultBrand} saved={result.override} surfaces={result.surfaces} />;
}
