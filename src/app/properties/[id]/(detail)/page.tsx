import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AssetDetailNext, { type AssetDetailNextProps } from '@/components/asset-detail/AssetDetailNext';
import { isNewCaseKind, isRequestSourcedKind } from '@/lib/property-case-entry';
import { loadAssetDetail } from '@/lib/asset-detail/load';
import { requestContext } from '@/lib/current-request-context';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { assetDetailAccountsFor, demoAssetDetail } from '@/lib/demo-seed/mock-data/asset-detail';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { isUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { registrationHref } from '@/lib/properties/registration-display';
import { loadPropertyDetail } from '@/lib/property-detail-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '物件詳情｜租房雲端管理平台' };

// 資產詳情（MIL-177、#888、#955）。新版是唯一的畫面：tab=cases 先開案件分頁。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，與合約詳情相同。
// id 是物件的營運資料編號（ULID）時讀資料庫（#915），看得到的範圍由資料庫的讀取政策決定；
// id 是示範資料的物件代號時讀示範資料，account 選示範帳號。示範資料只在示範與測試環境有效。
export default async function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ account?: string | string[]; tab?: string | string[]; create?: string | string[]; request?: string | string[] }>;
}) {
  const { id } = await params;
  const { account, tab, create, request } = await searchParams;
  const openTab = tab === 'cases' ? 'cases' : 'units';
  // 舊的建立網址（/contracts/new）與申請詳情的擬約連結帶來的種類與來源申請：進頁就開建立對話框（#947、#948）
  const createKind = typeof create === 'string' && isNewCaseKind(create) ? create : null;
  const opening = createKind ? { kind: createKind, ...(isRequestSourcedKind(createKind) && isUlid(request) ? { requestId: request } : {}) } : undefined;
  if (isUlid(id)) return <LiveAssetDetailPage id={id} tab={openTab} create={opening} />;
  return <AssetDetailDemoPage id={id} account={typeof account === 'string' ? account : undefined} tab={openTab} />;
}

/** 示範代號的資產不讀資料庫（只在示範與測試環境，其他環境是找不到），但仍要登入。日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的物件是找不到。 */
async function AssetDetailDemoPage({ id, account, tab }: { id: string; account: string | undefined; tab: 'units' | 'cases' }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}`)}`);
  }
  if (!demoDataEnabled()) notFound();
  const accounts = assetDetailAccountsFor(id);
  // 沒帶 account 時，用第一個看得到的帳號；帶了帳號卻看不到（含不存在的帳號），是找不到
  const email = account === undefined ? accounts[0]?.email : (account as AccountEmail);
  const detail = email ? demoAssetDetail(email, id, taipeiDateOf(new Date()) as SpecDate) : null;
  if (!email || !detail) notFound();
  return <AssetDetailNext detail={detail} tab={tab} />;
}

/** 讀資料庫：登入的組織身分看得到這件資產才有內容。別的組織的、不存在的、沒有權限的，對外同一個畫面（找不到）。 */
async function LiveAssetDetailPage({ id, tab, create }: { id: string; tab: 'units' | 'cases'; create?: AssetDetailNextProps['create'] }) {
  let result;
  try {
    result = await loadAssetDetail(id, taipeiDateOf(new Date()));
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}`)}`);
  }
  if (result.kind === 'not_found') {
    // 這一筆是登錄申請：導到申請詳情（MIL-221）。資產詳情只收已登錄的物件
    const asProperty = await loadPropertyDetail(id).catch(() => null);
    if (asProperty?.kind === 'registration') redirect(registrationHref(id));
    notFound();
  }
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  return <AssetDetailNext detail={result.detail} tab={tab} {...(create ? { create } : {})} />;
}
