import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import CaseDetailNext from '@/components/case-detail/CaseDetailNext';
import { casePanes } from '@/components/case-detail/case-panes';
import { requestContext } from '@/lib/current-request-context';
import { loadCaseDetailNext, type CaseDetailNextLoad } from '@/lib/case-detail/server';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenDetail from './ForbiddenDetail';

export const metadata: Metadata = { title: '案件詳情｜租房雲端管理平台' };

// 案件詳情（MIL-115、MIL-184、#874、#913、#955、#986）。新版是唯一的畫面，載入中的骨架畫面在同資料夾的 loading.tsx。
// 一律讀資料庫，看得到什麼由登入者與案件的關係決定。網址的 ?account= 不再有作用。
export default async function CaseDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  return <CaseDetailBody id={id} />;
}

/**
 * 編號是案件編號（ULID）時讀資料庫。不是時（含舊的示範代號）不送進資料庫查詢：沒登入導向登入，已登入是找不到。
 */
async function CaseDetailBody({ id }: { id: string }) {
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
  notFound();
}
