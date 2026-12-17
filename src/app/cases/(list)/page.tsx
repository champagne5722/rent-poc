import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import CaseList from '@/components/CaseList';
import CaseListNext from '@/components/case-list/CaseListNext';
import { requestContext } from '@/lib/current-request-context';
import { loadCaseList, type CaseListLoad } from '@/lib/case-list-load';
import { DEMO_CASE_ACCOUNTS, demoCaseRows, resolveDemoCaseAccount } from '@/lib/demo-seed/mock-data/case-list-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.cases) };

// 案件列表（MIL-115、MIL-184）：目前組織主辦的案件，加上自己是成員的別組織案件（ADR-0023 決議 1）。
// 資料在 server component 載入，CaseList 只管狀態分組與欄位。載入中的骨架畫面在同資料夾的 loading.tsx。
// 這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /cases/[id]。
// 網址帶 ui=next 時是新版的案件列表（#872），資料用示範資料，account 選示範帳號。資料庫接上後取代下面的舊版。
export default async function CasesPage({ searchParams }: { searchParams: Promise<{ ui?: string | string[]; account?: string | string[] }> }) {
  const { ui, account } = await searchParams;
  if (ui === 'next') return <CaseListNextPage account={typeof account === 'string' ? account : undefined} />;

  let result: CaseListLoad;
  try {
    result = await loadCaseList();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fcases');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  return <CaseList rows={result.rows} />;
}

/** 新版不讀資料庫，但仍要登入。列的日期平移到今天（台北日期），所以在 server 端算好再傳。 */
async function CaseListNextPage({ account }: { account: string | undefined }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent('/cases?ui=next')}`);
  }
  const email = resolveDemoCaseAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <CaseListNext rows={demoCaseRows(email, today)} account={email} accounts={DEMO_CASE_ACCOUNTS} />;
}
