import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import CoOwnerConsentReviewPanel from '@/components/CoOwnerConsentReviewPanel';
import { loadCoOwnerConsentReview, type CoOwnerConsentReviewLoad } from '@/lib/ownership/co-owner-desk-load';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('共有人同意書核對') };

// 審核台的共有人同意書核對（MIL-227 畫面段甲）。資料在 server component 載入，CoOwnerConsentReviewPanel 把資料整理成資訊頁版型（#1131）。
// 這個檔只選主元件並傳資料（G5，路由登記表 src/lib/ui-structure/route-registry.mjs）。
// 載入中的骨架畫面在同資料夾的 loading.tsx，失敗畫面在 error.tsx，找不到的畫面在 not-found.tsx。
export default async function CoOwnerConsentReviewPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let result: CoOwnerConsentReviewLoad;
  try {
    result = await loadCoOwnerConsentReview(id);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/desk/co-owner-consents/${id}`)}`);
  }
  if (result.kind === 'not_found') notFound();
  if (result.kind === 'forbidden') return <CoOwnerConsentReviewPanel notice="只有平台營運者身分能開啟審核台。請從左上角切換身分。" />;
  return <CoOwnerConsentReviewPanel header={result.header} preview={result.preview} today={result.today} />;
}
