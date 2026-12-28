import type { Metadata } from 'next';
import { notFound, redirect, unstable_rethrow } from 'next/navigation';
import CaseDetailNext from '@/components/case-detail/CaseDetailNext';
import { caseCancelPeriods, casePanes } from '@/components/case-detail/case-panes';
import { requestContext } from '@/lib/current-request-context';
import { loadCaseDetailNext, type CaseDetailNextLoad } from '@/lib/case-detail/server';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('案件詳情') };

// 案件詳情（MIL-115、MIL-184、#874、#913、#955、#986、#1394）。畫面是認可的原型的官方外觀（components/case-detail/CaseDetailNext.tsx），載入中的骨架畫面在同資料夾的 loading.tsx。
// 一律讀資料庫，看得到什麼由登入者與案件的關係決定。網址的 ?account= 不再有作用。
export default async function CaseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CaseDetailBody id={id} />;
}

/**
 * 編號是案件編號（ULID）時讀資料庫。不是時（含舊的示範代號）不送進資料庫查詢：沒登入導向登入，已登入是找不到。
 * 讀不到時（資料庫錯誤）顯示載入失敗。
 */
async function CaseDetailBody({ id }: { id: string }) {
  if (isUlid(id)) {
    let result: CaseDetailNextLoad;
    try {
      result = await loadCaseDetailNext(id);
    } catch (error) {
      // Next 自己的控制流程例外（redirect、notFound、動態渲染的訊號）交還給 Next，不當成讀取失敗
      unstable_rethrow(error);
      if (error instanceof Unauthenticated) redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);
      // 讀取失敗：照認可的原型顯示載入失敗與「重新載入」，不是整頁的錯誤畫面。原因留在伺服器的紀錄
      console.error('[cases] 案件詳情讀取失敗', error);
      return <CaseDetailNext status="error" caseId={id} />;
    }
    if (result.kind === 'not_found') notFound();
    if (result.kind === 'forbidden') return <ForbiddenDetail />;
    return <CaseDetailNext detail={result.detail} panes={casePanes(result.detail)} cancelPeriods={caseCancelPeriods(result.detail)} />;
  }
  try {
    await requestContext();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/cases/${id}`)}`);
  }
  notFound();
}
