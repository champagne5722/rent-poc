import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import PropertyDetail from '@/components/PropertyDetail';
import AssetDetailNext from '@/components/asset-detail/AssetDetailNext';
import { loadAssetDetail } from '@/lib/asset-detail/load';
import { requestContext } from '@/lib/current-request-context';
import { assetDetailAccountsFor, demoAssetDetail } from '@/lib/demo-seed/mock-data/asset-detail';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { isUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { registrationHref } from '@/lib/properties/registration-display';
import { loadPropertyDetail, type PropertyDetailLoad } from '@/lib/property-detail-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '物件詳情｜租房雲端管理平台' };

// 物件詳情（MIL-177）。資料在 server component 載入，PropertyDetail 只管畫面與操作。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，與合約詳情相同。
// 網址帶 ui=next 時是新版的資產詳情（#888）：tab=cases 先開案件分頁。id 是物件的營運資料編號（ULID）時讀資料庫（#915），
// 看得到的範圍由資料庫的讀取政策決定；id 是示範資料的物件代號時讀示範資料，account 選示範帳號。
export default async function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ui?: string | string[]; account?: string | string[]; tab?: string | string[] }>;
}) {
  const { id } = await params;
  const { ui, account, tab } = await searchParams;
  if (ui === 'next') {
    const openTab = tab === 'cases' ? 'cases' : 'units';
    if (isUlid(id)) return <LiveAssetDetailPage id={id} tab={openTab} />;
    return <AssetDetailNextPage id={id} account={typeof account === 'string' ? account : undefined} tab={openTab} />;
  }
  let result: PropertyDetailLoad;
  try {
    result = await loadPropertyDetail(id);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}`)}`);
  }
  if (result.kind === 'not_found') notFound();
  // 這一筆是登錄申請：導到申請詳情（MIL-221）
  if (result.kind === 'registration') redirect(registrationHref(id));
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  const { kind, ...data } = result;
  void kind;
  return <PropertyDetail {...data} />;
}

/** 新版不讀資料庫，但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的物件是找不到。 */
async function AssetDetailNextPage({ id, account, tab }: { id: string; account: string | undefined; tab: 'units' | 'cases' }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}?ui=next`)}`);
  }
  const accounts = assetDetailAccountsFor(id);
  // 沒帶 account 時，用第一個看得到的帳號；帶了帳號卻看不到（含不存在的帳號），是找不到
  const email = account === undefined ? accounts[0]?.email : (account as AccountEmail);
  const detail = email ? demoAssetDetail(email, id, taipeiDateOf(new Date()) as SpecDate) : null;
  if (!email || !detail) notFound();
  return <AssetDetailNext detail={detail} account={email} accounts={accounts} tab={tab} />;
}

/** 新版讀資料庫：登入的組織身分看得到這件資產才有內容。別的組織的、不存在的、沒有權限的，對外同一個畫面（找不到）。 */
async function LiveAssetDetailPage({ id, tab }: { id: string; tab: 'units' | 'cases' }) {
  let result;
  try {
    result = await loadAssetDetail(id, taipeiDateOf(new Date()));
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}?ui=next`)}`);
  }
  if (result.kind === 'not_found') notFound();
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  return <AssetDetailNext detail={result.detail} tab={tab} />;
}
