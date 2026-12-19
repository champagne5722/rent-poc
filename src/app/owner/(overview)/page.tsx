// 資產總覽（MIL-96、#889、#916、#955）。新版是唯一的畫面：讀資料庫，範圍由登入者的組織脈絡決定。
// 帶 account 是示範資料，選示範帳號；只在示範與測試環境有效，其他環境忽略 account（#955）。
import { notFound, redirect } from 'next/navigation';
import AssetOverviewNext from '@/components/asset-overview/AssetOverviewNext';
import { deriveAssetOverview } from '@/lib/asset-overview/derive';
import { loadAssetOverviewSource } from '@/lib/asset-overview/load';
import { authorize, bindAccessContext } from '@/lib/authorize';
import { requestContext } from '@/lib/current-request-context';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { taipeiDateOf } from '@/lib/review-period';
import { withTx } from '@/lib/pg/database';
import { toDbContext, Unauthenticated } from '@/lib/request-context';

export default async function OwnerHomePage({ searchParams }: { searchParams: Promise<{ account?: string | string[] }> }) {
  const { account } = await searchParams;
  return <AssetOverviewPage account={typeof account === 'string' && demoDataEnabled() ? account : undefined} />;
}

/**
 * 要登入。沒帶 account 時讀資料庫：看得到哪些資產由登入者的組織脈絡與資料庫的 RLS 決定，
 * 登入的不是組織身分（承租人、營運者）時沒有資產。帶 account 是示範資料，日期平移到今天（台北日期），所以在 server 端算好再傳；帶了不存在的示範帳號是找不到。
 */
async function AssetOverviewPage({ account }: { account: string | undefined }) {
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(account ? `/owner?account=${encodeURIComponent(account)}` : '/owner')}`);
  }
  if (account === undefined) {
    if (rc.kind !== 'org') return <AssetOverviewNext overview={deriveAssetOverview([], () => null)} />;
    const ctx = rc;
    // 三個 authorize() 與資產總覽的資料載入同一組：這個組織身分有沒有資格讀物件與案件
    const overviewSource = await withTx(toDbContext(ctx), async (tx) => {
      bindAccessContext(tx, ctx);
      await authorize(tx, 'property.read', { type: 'org' });
      await authorize(tx, 'case.list', { type: 'org' });
      return loadAssetOverviewSource(tx, new Date());
    });
    return <AssetOverviewNext overview={deriveAssetOverview(overviewSource.rows, (row) => overviewSource.hrefs.get(row.id) ?? null)} />;
  }
  const email = DEMO_ASSET_ACCOUNTS.find((a) => a.email === account)?.email;
  if (!email) notFound();
  const overview = demoAssetOverview(email as AccountEmail, taipeiDateOf(new Date()) as SpecDate);
  return <AssetOverviewNext overview={overview} account={email} accounts={DEMO_ASSET_ACCOUNTS} />;
}
