import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import RegistrationsPage from '@/components/RegistrationsPage';
import AssetListNext from '@/components/asset-list/AssetListNext';
import PropertyList from '@/components/property-list/PropertyList';
import { requestContext } from '@/lib/current-request-context';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows, resolveDemoAssetAccount } from '@/lib/demo-seed/mock-data/asset-list-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { parsePropertiesTab } from '@/lib/properties/registration-display';
import { loadPropertyList, type PropertyListLoad } from '@/lib/property-list-load';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.properties) };

// 物件列表（MIL-177、MIL-221）。資料在 server component 載入，PropertyList 管列表的篩選、顯示與操作。
// 網址的 tab=registrations 開登錄申請頁（#832：新版列表沒有分頁，申請獨立成一頁，網址不變）。
// 打開就是物件列表（#778、#832），不帶參數。
// 網址帶 ui=next 時是新版的資產列表（#873），資料用示範資料，account 選示範帳號。資料庫接上後取代下面的物件列表。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /properties/[id]。
export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; ui?: string | string[]; account?: string | string[] }> }) {
  const { tab, ui, account } = await searchParams;
  if (ui === 'next') return <AssetListNextPage account={typeof account === 'string' ? account : undefined} />;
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
    <PropertyList groups={result.groups} registrationCount={result.registrations.length} canRegister={result.canRegister} />
  );
}

/** 新版不讀資料庫，但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。 */
async function AssetListNextPage({ account }: { account: string | undefined }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(account ? `/properties?ui=next&account=${encodeURIComponent(account)}` : '/properties?ui=next')}`);
  }
  const email = resolveDemoAssetAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <AssetListNext rows={demoAssetRows(email, today)} account={email} accounts={DEMO_ASSET_ACCOUNTS} />;
}
