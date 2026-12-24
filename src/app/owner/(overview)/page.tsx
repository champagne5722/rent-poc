// 資產總覽（MIL-96、#889、#916、#955、#986）。新版是唯一的畫面：一律讀資料庫，範圍由登入者的組織脈絡決定；網址的 account 不影響結果。
import { redirect } from 'next/navigation';
import AssetOverviewNext from '@/components/asset-overview/AssetOverviewNext';
import { deriveAssetOverview } from '@/lib/asset-overview/derive';
import { loadAssetOverviewSource } from '@/lib/asset-overview/load';
import { authorize, bindAccessContext } from '@/lib/authorize';
import { requestContext } from '@/lib/current-request-context';
import { withTx } from '@/lib/pg/database';
import { toDbContext, Unauthenticated } from '@/lib/request-context';

export default async function OwnerHomePage() {
  return <AssetOverviewPage />;
}

/**
 * 要登入。看得到哪些資產由登入者的組織脈絡與資料庫的 RLS 決定，
 * 登入的不是組織身分（承租人、營運者）時沒有資產。
 */
async function AssetOverviewPage() {
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fowner');
  }
  if (rc.kind !== 'org') return <AssetOverviewNext overview={deriveAssetOverview([], () => null)} />;
  const ctx = rc;
  // 三個 authorize() 與資產總覽的資料載入同一組：這個組織身分有沒有資格讀物件與案件
  const overviewSource = await withTx(toDbContext(ctx), async (tx) => {
    bindAccessContext(tx, ctx);
    await authorize(tx, 'property.read', { type: 'org' });
    await authorize(tx, 'case.list', { type: 'org' });
    return loadAssetOverviewSource(tx, new Date(), ctx.orgId);
  });
  return <AssetOverviewNext overview={deriveAssetOverview(overviewSource.rows, (row) => overviewSource.hrefs.get(row.id) ?? null)} />;
}
