import type { Metadata } from 'next';
import ShellComposition from '@/components/design-system-settings/ShellComposition';
import { demoStateOf } from '@/lib/design-system/demo-state';
import { DS_THEME_PARAM, compositionTheme } from '@/lib/design-system/ds-theme';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 應用組合「外框」的示範頁（#1132）。?state=loading、error、empty 切換狀態。只有平台營運者身分能開啟；權限在伺服器端判斷。
// 這個檔只選主元件並傳資料（G5）。
export default async function ShellCompositionPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state, [DS_THEME_PARAM]: theme } = await searchParams;
  const access = await openDesignSystem('/settings/design-system/compositions/shell');
  return <ShellComposition forbidden={access === 'forbidden'} state={demoStateOf(state)} theme={compositionTheme(theme)} />;
}
