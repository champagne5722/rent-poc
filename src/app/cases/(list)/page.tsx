import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect, unstable_rethrow } from 'next/navigation';
import CaseListPage, { type CaseListPageProps } from '@/components/case-list/CaseListPage';
import { loadCanCreateCase } from '@/lib/case-create/can-create';
import { loadCaseListNext } from '@/lib/case-list/load';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.cases) };

// 案件列表（MIL-115、MIL-184、#872、#911、#955、#1392）：目前組織主辦的案件，加上自己是成員的別組織案件（ADR-0023 決議 1）。
// 畫面是認可的原型的官方外觀（components/case-list/CaseListPage.tsx）；讀資料庫，看得到的範圍由登入者決定。載入中的骨架在同資料夾的 loading.tsx。
// 這頁放在 (list) 路由群組，讓骨架只套用在列表，不套用到 /cases/[id]。
// 資料只來自資料庫（#987）；網址的 account 不再切換成示範資料。
/** 讀資料庫。沒登入導向登入，不是組織身分或沒有權限時顯示沒有權限，讀不到時顯示載入失敗。 */
export default async function CasesPage() {
  let view: CaseListPageProps;
  try {
    const result = await loadCaseListNext();
    view = result.kind === 'forbidden' ? { forbidden: true } : { rows: result.rows, canCreate: await loadCanCreateCase() };
  } catch (error) {
    // Next 自己的控制流程例外（redirect、notFound、動態渲染的訊號）交還給 Next，不當成讀取失敗
    unstable_rethrow(error);
    if (error instanceof Unauthenticated) redirect('/login?next=%2Fcases');
    // 讀取失敗：照認可的原型顯示載入失敗與「重新載入」，不是整頁的錯誤畫面。原因留在伺服器的紀錄
    console.error('[cases] 案件列表讀取失敗', error);
    return <CaseListPage status="error" />;
  }
  return <CaseListPage {...view} />;
}
