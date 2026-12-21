import type { Metadata } from 'next';
import ListComposition from '@/components/design-system-settings/ListComposition';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 應用組合「資料列表」的示範頁（#1222）。?select=multi 是可勾選多筆，?state=loading、error、empty 切換狀態。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function ListCompositionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const theme = await dsThemeOf(searchParams);
  const access = await openDesignSystem('/settings/design-system/compositions/list');
  return <ListComposition forbidden={access === 'forbidden'} params={params} theme={theme} />;
}
