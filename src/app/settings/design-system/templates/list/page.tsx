import type { Metadata } from 'next';
import DemoList from '@/components/design-system-settings/DemoList';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 列表版型的示範頁（#1132）。只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function DemoListPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const access = await openDesignSystem('/settings/design-system/templates/list');
  return <DemoList forbidden={access === 'forbidden'} theme={await dsThemeOf(searchParams)} />;
}
