import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import CaseDetail from '@/components/CaseDetail';
import CaseDetailNext from '@/components/case-detail/CaseDetailNext';
import { requestContext } from '@/lib/current-request-context';
import { demoCaseDetail, detailAccountsFor, resolveDemoDetailAccount } from '@/lib/demo-seed/mock-data/case-detail';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { loadCaseDetail, type CaseDetailLoad } from '@/lib/case-detail-load';
import { loadCaseDetailNext, type CaseDetailNextLoad } from '@/lib/case-detail/server';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '案件詳情｜租房雲端管理平台' };

// 案件詳情（MIL-115、MIL-184）：主辦組織的成員看得到全部，管理員與業務人員能加入共同承租人。
// 資料在 server component 載入，CaseDetail 只管畫面與操作。載入中的骨架畫面在同資料夾的 loading.tsx。
// 網址帶 ui=next 時是新版的案件詳情（#874、#913）：編號是資料庫的案件編號時讀資料庫，看得到什麼由登入者與案件的關係決定；
// 編號是示範代號時用示範資料（資料庫還沒有送簽後、進行中與已結案的案件），account 選示範帳號。
export default async function CaseDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }>;
}) {
  const { id } = await params;
  const { ui, account } = await searchParams;
  if (ui === 'next') return <CaseDetailNextPage id={id} account={typeof account === 'string' ? account : undefined} />;
  let result: CaseDetailLoad;
  try {
    result = await loadCaseDetail(id);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);
  }
  if (result.kind === 'not_found') notFound();
  if (result.kind === 'forbidden') return <ForbiddenDetail />;
  const { kind: _kind, ...detail } = result;
  void _kind;
  return <CaseDetail caseId={id} detail={detail} />;
}

/**
 * 新版詳情。編號是案件編號（ULID）時讀資料庫；不是時是示範代號，用示範資料。兩者都要登入。
 * 示範資料的日期平移到今天（台北日期），所以在 server 端算好再傳。這個帳號看不到的示範案件是找不到。
 */
async function CaseDetailNextPage({ id, account }: { id: string; account: string | undefined }) {
  if (isUlid(id)) {
    let result: CaseDetailNextLoad;
    try {
      result = await loadCaseDetailNext(id);
    } catch (error) {
      if (!(error instanceof Unauthenticated)) throw error;
      redirect(`/login?next=${encodeURIComponent(`/cases/${id}?ui=next`)}`);
    }
    if (result.kind === 'not_found') notFound();
    if (result.kind === 'forbidden') return <ForbiddenDetail />;
    return <CaseDetailNext detail={result.detail} />;
  }
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/cases/${id}?ui=next`)}`);
  }
  const accounts = detailAccountsFor(id);
  // 沒帶 account 時，預設帳號看不到的案件改用第一個看得到的帳號；帶了帳號卻看不到，仍是找不到
  const email = account === undefined && accounts.length > 0 ? accounts[0].email : resolveDemoDetailAccount(account);
  const detail = demoCaseDetail(email, id, taipeiDateOf(new Date()) as SpecDate);
  if (!detail) notFound();
  return <CaseDetailNext detail={detail} account={email} accounts={accounts} />;
}
