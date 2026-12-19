import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import RegistrationsPage from '@/components/RegistrationsPage';
import AssetListNext from '@/components/asset-list/AssetListNext';
import { requestContext } from '@/lib/current-request-context';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { DEMO_ASSET_ACCOUNTS, demoAssetRows, resolveDemoAssetAccount } from '@/lib/demo-seed/mock-data/asset-list-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { parsePropertiesTab } from '@/lib/properties/registration-display';
import { loadAssetList } from '@/lib/asset-list/live-load';
import { loadPropertyList, type PropertyListLoad } from '@/lib/property-list-load';
import { loadCanRegisterProperty } from '@/lib/property-register-load';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.properties) };

// 資產列表（MIL-177、MIL-221、#873、#912、#955）。新版是唯一的畫面：讀資料庫，看得到的範圍由登入者決定。
// 網址的 tab=registrations 開登錄申請頁（#832：新版列表沒有分頁，申請獨立成一頁，網址不變）。
// 帶了 account 是示範資料（八個示範帳號，規格 4.4），用來看資料庫還沒有的第二批資料（送簽後、進行中、已結案）。
// 示範資料只在示範與測試環境有效，其他環境忽略 account。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /properties/[id]。
export default async function PropertiesPage({ searchParams }: { searchParams: Promise<{ tab?: string | string[]; account?: string | string[] }> }) {
  const { tab, account } = await searchParams;
  if (parsePropertiesTab(tab) === 'registrations') return <RegistrationsTab />;
  return typeof account === 'string' && demoDataEnabled() ? <DemoAssetListPage account={account} /> : <AssetListPage />;
}

/** 登錄申請頁（網址的 tab=registrations，#832）。申請還沒有新版畫面，沿用既有的頁面。 */
async function RegistrationsTab() {
  let result: PropertyListLoad;
  try {
    result = await loadPropertyList();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties%3Ftab%3Dregistrations');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  return <RegistrationsPage registrations={result.registrations} canRegister={result.canRegister} />;
}

/** 資產列表讀資料庫。沒登入時導向登入；沒有權限時顯示沒有權限的畫面。 */
async function AssetListPage() {
  let result: Awaited<ReturnType<typeof loadAssetList>>;
  try {
    result = await loadAssetList();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  // 頁首的「新增物件」只給有登錄物件權限的身分（property.manage，與 /properties/new 相同）
  return <AssetListNext rows={result.rows} canRegister={await loadCanRegisterProperty()} />;
}

/** 示範資料不讀資料庫，但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。 */
async function DemoAssetListPage({ account }: { account: string }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties?account=${encodeURIComponent(account)}`)}`);
  }
  const email = resolveDemoAssetAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <AssetListNext rows={demoAssetRows(email, today)} account={email} accounts={DEMO_ASSET_ACCOUNTS} />;
}
