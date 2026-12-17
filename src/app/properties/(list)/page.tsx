import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import RegistrationsPage from '@/components/RegistrationsPage';
import PropertyListNext from '@/components/property-next/PropertyListNext';
import { parsePropertiesTab } from '@/lib/properties/registration-display';
import { loadPropertyList, type PropertyListLoad } from '@/lib/property-list-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.properties) };

// 物件列表（MIL-177、MIL-221）。資料在 server component 載入，PropertyListNext 管列表的篩選、顯示與操作。
// 網址的 tab=registrations 開登錄申請頁（#832：新版列表沒有分頁，申請獨立成一頁，網址不變）。
// 打開就是新版（#778、#832），不帶參數。舊網址的 ui=next 不再有作用，畫面相同。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /properties/[id]。
export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[] }> }) {
  const { tab } = await searchParams;
  let result: PropertyListLoad;
  try {
    result = await loadPropertyList();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  if (parsePropertiesTab(tab) === 'registrations') {
    return <RegistrationsPage registrations={result.registrations} canRegister={result.canRegister} />;
  }
  return (
    <PropertyListNext groups={result.groups} registrationCount={result.registrations.length} vocabulary={result.vocabulary} canRegister={result.canRegister} />
  );
}
