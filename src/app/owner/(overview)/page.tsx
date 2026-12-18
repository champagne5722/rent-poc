// 屋主資產總覽（MIL-96）。在 server 端讀事實並推導，client 元件只負責篩選與呈現。
// 資料來源是 PostgreSQL adapter（MIL-99）：單位集合、案件與屋主送出的申請。
// 委託管理案件（屋主是委託人）列在「委託管理」區塊（MIL-252）。
// 修繕數、等待簽署的角色與共有標示已接上資料（MIL-102 資料段）。帳務的來源還不存在，事實裡標成沒有資料（MIL-101）。
import { notFound, redirect } from 'next/navigation';
import AssetOverviewNext from '@/components/asset-overview/AssetOverviewNext';
import OwnerOverview from '@/components/OwnerOverview';
import { deriveAssetOverview } from '@/lib/asset-overview/derive';
import { loadAssetOverviewSource } from '@/lib/asset-overview/load';
import { authorize, bindAccessContext } from '@/lib/authorize';
import { requestContext } from '@/lib/current-request-context';
import { DEMO_ASSET_ACCOUNTS } from '@/lib/demo-seed/mock-data/asset-list-rows';
import { demoAssetOverview } from '@/lib/demo-seed/mock-data/asset-overview';
import type { AccountEmail } from '@/lib/demo-seed/mock-data/codes';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { taipeiDateOf } from '@/lib/review-period';
import { withTx } from '@/lib/pg/database';
import { toDbContext, Unauthenticated } from '@/lib/request-context';
import { currentOwnerSession } from '@/lib/current-owner-session';
import { deriveAttention, deriveMandatorCases, deriveOverview } from '@/lib/owner-overview';
import { createPgOverviewSource } from '@/lib/owner-overview-pg-source';
import { loadCanRegisterProperty } from '@/lib/property-register-load';
import { formatAsOf, todayInTaipei } from '@/lib/owner-overview-source';

const source = createPgOverviewSource();

// 網址帶 ui=next 時是新版的資產總覽（#889、#916）：沒帶 account 讀資料庫，範圍由登入者的組織脈絡決定；帶 account 是示範資料，選示範帳號。
// 新版取代下面的舊版之前，舊版照舊。
export default async function OwnerHomePage({ searchParams }: { searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }> }) {
  const { ui, account } = await searchParams;
  if (ui === 'next') return <AssetOverviewNextPage account={typeof account === 'string' ? account : undefined} />;
  // 沒有屋主身分時，OwnerShell 顯示空狀態，不渲染這頁
  const session = await currentOwnerSession();
  if (!session) return null;

  const facts = await source.load(session);
  // 判斷在伺服器端做：沒有登錄物件的權限（property.manage）時，畫面沒有入口
  const canRegister = await loadCanRegisterProperty();
  const today = todayInTaipei(new Date(facts.asOf));
  const { summary, rows } = deriveOverview(facts, today);

  return (
    <OwnerOverview
      summary={summary}
      rows={rows}
      attention={deriveAttention(rows, today)}
      mandates={deriveMandatorCases(facts)}
      asOfLabel={formatAsOf(summary.asOf)}
      canRegister={canRegister}
    />
  );
}

/**
 * 新版要登入。沒帶 account 時讀資料庫：看得到哪些資產由登入者的組織脈絡與資料庫的 RLS 決定，
 * 登入的不是組織身分（承租人、營運者）時沒有資產。帶 account 是示範資料，日期平移到今天（台北日期），所以在 server 端算好再傳；帶了不存在的示範帳號是找不到。
 */
async function AssetOverviewNextPage({ account }: { account: string | undefined }) {
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(account ? `/owner?ui=next&account=${encodeURIComponent(account)}` : '/owner?ui=next')}`);
  }
  if (account === undefined) {
    if (rc.kind !== 'org') return <AssetOverviewNext overview={deriveAssetOverview([], () => null)} />;
    const ctx = rc;
    // 三個 authorize() 與舊版總覽同一組：這個組織身分有沒有資格讀物件與案件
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
