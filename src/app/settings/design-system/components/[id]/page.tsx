import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import DesignSystemComponent from '@/components/design-system-settings/DesignSystemComponent';
import { dsThemeOf } from '@/lib/design-system/ds-theme-server';
import { openDesignSystem } from '@/lib/design-system/access';
import { componentView } from '@/lib/design-system/showcase-view';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 設計系統展示站的元件頁（#1132）：/settings/design-system/components/<代號>，代號在 lib/design-system/catalog.ts。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function DesignSystemComponentPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const theme = await dsThemeOf(searchParams);
  const access = await openDesignSystem(`/settings/design-system/components/${id}`);
  if (access === 'forbidden') return <DesignSystemComponent id={id} forbidden theme={theme} />;
  if (!componentView(id)) notFound();
  return <DesignSystemComponent id={id} theme={theme} />;
}
