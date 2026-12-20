import type { Metadata } from 'next';
import DemoInfo from '@/components/design-system-settings/DemoInfo';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 資訊頁版型的示範頁（#1132）：預設是詳情，?mode=guided 是引導式建立。只有平台營運者身分能開啟；權限在伺服器端判斷。
// 這個檔只選主元件並傳資料（G5）。
export default async function DemoInfoPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { mode } = await searchParams;
  const theme = await dsThemeOf(searchParams);
  const access = await openDesignSystem(`/settings/design-system/templates/info${mode === 'guided' ? '?mode=guided' : ''}`);
  return <DemoInfo mode={mode === 'guided' ? 'guided' : 'detail'} forbidden={access === 'forbidden'} theme={theme} />;
}
