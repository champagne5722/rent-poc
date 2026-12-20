import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import CaseDetailNext from '@/components/case-detail/CaseDetailNext';
import { casePanes } from '@/components/case-detail/case-panes';
import { requestContext } from '@/lib/current-request-context';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { demoCaseDetail, detailAccountsFor, resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { loadCaseDetailNext, type CaseDetailNextLoad } from '@/lib/case-detail/server';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '案件詳情｜租房雲端管理平台' };

// 案件詳情（MIL-115、MIL-184、#874、#913、#955）。新版是唯一的畫面，載入中的骨架畫面在同資料夾的 loading.tsx。
// 編號是資料庫的案件編號時讀資料庫，看得到什麼由登入者與案件的關係決定；
// 編號是示範代號時用示範資料（資料庫還沒有送簽後、進行中與已結案的案件），account 選示範帳號。示範資料只在示範與測試環境有效。
export default async function CaseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ account?: string | string[] }>;
}) {
  const { id } = await params;
  const { account } = await searchParams;
  return <CaseDetailBody id={id} account={typeof account === 'string' ? account : undefined} />;
}

/**
 * 編號是案件編號（ULID）時讀資料庫；不是時是示範代號，用示範資料（只在示範與測試環境，其他環境是找不到）。兩者都要登入。
 * 示範資料的日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的示範案件是找不到。
 */
async function CaseDetailBody({ id, account }: { id: string; account: string | undefined }) {
  if (isUlid(id)) {
    let result: CaseDetailNextLoad;
    try {
      result = await loadCaseDetailNext(id);
    } catch (error) {
      if (!(error instanceof Unauthenticated)) throw error;
      redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);
    }
    if (result.kind === 'not_found') notFound();
    if (result.kind === 'forbidden') return <ForbiddenDetail />;
    return <CaseDetailNext detail={result.detail} panes={casePanes(result.detail)} />;
  }
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);
  }
  if (!demoDataEnabled()) notFound();
  const accounts = detailAccountsFor(id);
  // 沒帶 account 時，預設帳號看不到的案件改用第一個看得到的帳號；帶了帳號卻看不到，仍是找不到
  const email = account === undefined && accounts.length > 0 ? accounts[0].email : resolveDemoDetailAccount(account);
  const detail = demoCaseDetail(email, id, taipeiDateOf(new Date()) as SpecDate);
  if (!detail) notFound();
  return <CaseDetailNext detail={detail} />;
}
