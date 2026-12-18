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
import { loadAssetList } from '@/lib/asset-list/live-load';
import { loadPropertyList, type PropertyListLoad } from '@/lib/property-list-load';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.properties) };

// 物件列表（MIL-177、MIL-221）。資料在 server component 載入，PropertyList 管列表的篩選、顯示與操作。
// 網址的 tab=registrations 開登錄申請頁（#832：新版列表沒有分頁，申請獨立成一頁，網址不變）。
// 打開就是物件列表（#778、#832），不帶參數。
// 網址帶 ui=next 時是新版的資產列表（#873）：沒有帶 account 時讀資料庫（#912），看得到的範圍由登入者決定；
// 帶了 account 是示範資料（八個示範帳號，規格 4.4），用來看資料庫還沒有的第二批資料（送簽後、進行中、已結案）。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /properties/[id]。
export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; ui?: string | string[]; account?: string | string[] }> }) {
  const { tab, ui, account } = await searchParams;
  if (ui === 'next') return typeof account === 'string' ? <DemoAssetListNextPage account={account} /> : <AssetListNextPage />;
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

/** 新版的資產列表讀資料庫。沒登入時導向登入，登入後回到新版；沒有權限時顯示沒有權限的畫面。 */
async function AssetListNextPage() {
  let result: Awaited<ReturnType<typeof loadAssetList>>;
  try {
    result = await loadAssetList();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties%3Fui%3Dnext');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  return <AssetListNext rows={result.rows} />;
}

/** 示範資料不讀資料庫，但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。 */
async function DemoAssetListNextPage({ account }: { account: string }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties?ui=next&account=${encodeURIComponent(account)}`)}`);
  }
  const email = resolveDemoAssetAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <AssetListNext rows={demoAssetRows(email, today)} account={email} accounts={DEMO_ASSET_ACCOUNTS} />;
}
