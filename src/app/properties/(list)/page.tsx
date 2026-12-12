import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import PropertyListTabs from '@/components/PropertyListTabs';
import PropertyListNext from '@/components/property-next/PropertyListNext';
import { parsePropertiesTab } from '@/lib/properties/registration-display';
import { loadPropertyList, type PropertyListLoad } from '@/lib/property-list-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.properties) };

// 物件列表（MIL-177、MIL-221）。資料在 server component 載入，PropertyListTabs 管兩個分頁：物件與登錄申請。
// 網址的 tab=registrations 開在「登錄申請」分頁。
// 網址的 ui=next 開新版（#778，shadcn/ui 加 ReUI 的試做頁）。使用者確認效果前，舊版仍是預設。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /properties/[id]。
export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; ui?: string | string[] }> }) {
  const { tab, ui } = await searchParams;
  let result: PropertyListLoad;
  try {
    result = await loadPropertyList();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  if (ui === 'next') {
    return (
      <PropertyListNext groups={result.groups} registrationCount={result.registrations.length} vocabulary={result.vocabulary} canRegister={result.canRegister} />
    );
  }
  return (
    <PropertyListTabs
      groups={result.groups}
      registrations={result.registrations}
      vocabulary={result.vocabulary}
      initialTab={parsePropertiesTab(tab)}
      canRegister={result.canRegister}
    />
  );
}
