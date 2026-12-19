import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import CaseListNext from '@/components/case-list/CaseListNext';
import { requestContext } from '@/lib/current-request-context';
import { loadCaseListNext, type CaseListNextLoad } from '@/lib/case-list/load';
import { demoDataEnabled } from '@/lib/demo-seed/enabled';
import { DEMO_CASE_ACCOUNTS, demoCaseRows, resolveDemoCaseAccount } from '@/lib/demo-seed/mock-data/case-list-rows';
import type { SpecDate } from '@/lib/demo-seed/mock-data/dates';
import { Unauthenticated } from '@/lib/request-context';
import { taipeiDateOf } from '@/lib/review-period';
import ForbiddenList from './ForbiddenList';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.cases) };

// 案件列表（MIL-115、MIL-184、#872、#911、#955）：目前組織主辦的案件，加上自己是成員的別組織案件（ADR-0023 決議 1）。
// 新版是唯一的畫面：讀資料庫，看得到的範圍由登入者決定。載入中的骨架畫面在同資料夾的 loading.tsx。
// 這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /cases/[id]。
// 資料庫還沒有的示範案件（第二批：送簽之後）由示範資料補上，列與頁首標明。再帶 account 時是純示範資料，選示範帳號，第二批寫入後拿掉。
// 示範資料與 account 只在示範與測試環境有效（demoDataEnabled），其他環境忽略。
export default async function CasesPage({ searchParams }: { searchParams: Promise<{ account?: string | string[] }> }) {
  const { account } = await searchParams;
  return typeof account === 'string' && demoDataEnabled() ? <CaseListDemoPage account={account} /> : <CaseListPage />;
}

/** 讀資料庫。沒登入導向登入，不是組織身分或沒有權限時顯示沒有權限。 */
async function CaseListPage() {
  let result: CaseListNextLoad;
  try {
    result = await loadCaseListNext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fcases');
  }
  if (result.kind === 'forbidden') return <ForbiddenList />;
  return <CaseListNext rows={result.rows} account={result.email ?? ''} includesDemo={result.demoCount > 0} />;
}

/** 純示範資料的檢視（#872）：仍要登入。列的日期平移到今天（台北日期），所以在 server 端算好再傳。 */
async function CaseListDemoPage({ account }: { account: string }) {
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/cases?account=${encodeURIComponent(account)}`)}`);
  }
  const email = resolveDemoCaseAccount(account);
  const today = taipeiDateOf(new Date()) as SpecDate;
  return <CaseListNext rows={demoCaseRows(email, today)} account={email} accounts={DEMO_CASE_ACCOUNTS} />;
}
