import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import AssetDetailNext, { type AssetDetailNextProps } from '@/components/asset-detail/AssetDetailNext';
import { isNewCaseKind, isRequestSourcedKind } from '@/lib/property-case-entry';
import { loadAssetDetail } from '@/lib/asset-detail/load';
import { requestContext } from '@/lib/current-request-context';
import { isUlid } from '@/lib/pg/ulid';
import { taipeiDateOf } from '@/lib/review-period';
import { registrationHref } from '@/lib/properties/registration-display';
import { loadPropertyDetail } from '@/lib/property-detail-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('物件詳情') };

// 資產詳情（MIL-177、#888、#955、#986）。新版是唯一的畫面：tab=cases 先開案件分頁。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，與合約詳情相同。
// id 是物件的營運資料編號（ULID）時讀資料庫（#915），看得到的範圍由資料庫的讀取政策決定。網址的 ?account= 不再有作用。
// id 不是 ULID（含舊的示範代號）時不送進資料庫查詢：沒登入導向登入，已登入是找不到。
export default async function PropertyDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[]; create?: string | string[]; request?: string | string[] }>;
}) {
  const { id } = await params;
  const { tab, create, request } = await searchParams;
  const openTab = tab === 'cases' ? 'cases' : 'units';
  // 舊的建立網址（/contracts/new）與申請詳情的擬約連結帶來的種類與來源申請：進頁就開建立對話框（#947、#948）
  const createKind = typeof create === 'string' && isNewCaseKind(create) ? create : null;
  const opening = createKind ? { kind: createKind, ...(isRequestSourcedKind(createKind) && isUlid(request) ? { requestId: request } : {}) } : undefined;
  if (isUlid(id)) return <LiveAssetDetailPage id={id} tab={openTab} create={opening} />;
  return <NotAnAssetPage id={id} />;
}

/** 編號不是物件編號（含舊的示範代號）：不查資料庫。沒登入導向登入，已登入是找不到。 */
async function NotAnAssetPage({ id }: { id: string }): Promise<never> {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/properties/${id}`)}`);
  }
  notFound();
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
