import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractDocMember from '@/components/contract-doc/ContractDocMember';
import ContractDocNext from '@/components/contract-doc/ContractDocNext';
import { loadContractDoc } from '@/lib/contract-doc/load';
import { requestContext } from '@/lib/current-request-context';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';
import { SIGNING_METHOD_TEXT } from '@/lib/labels/paper-signing-labels';
import { CONSENT_FAILURE_TEXT } from '@/lib/labels/sublease-consent-send-labels';
import ForbiddenDetail from './ForbiddenDetail';
import { documentTitle } from '@/lib/nav/labels';

const NOTICES: Record<string, string> = { ...CONSENT_FAILURE_TEXT, copied: '已複製為新草稿', voided: '合約已撤回。要修改內容，請複製為新草稿', voided_copy_closed: '合約已撤回', sent: '已送簽，合約進入簽署流程，內容不能再修改', sent_paper: SIGNING_METHOD_TEXT.paperSent };

export const metadata: Metadata = { title: documentTitle('合約詳情') };

// 文件頁（MIL-175、#875、#914、#955）。合約是案件底下的文件，新版是唯一的畫面（舊的合約詳情不再有路由）。
// 載入中的骨架畫面在同資料夾的 loading.tsx。這頁放在 (detail) 路由群組，讓骨架只套用在詳情，不套用到附件頁。
// 一律讀資料庫（#914、#986）：id 是合約的 ID（org.contracts.id），不是 ID 的網址：未登入導向登入，已登入是找不到。網址不帶 ?account=。
export default async function ContractDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ notice?: string | string[] }>;
}) {
  const { id } = await params;
  const { notice } = await searchParams;
  if (!isUlid(id)) {
    // 沒登入先導向登入，登入後才知道是不是找不到（做法同案件詳情）
    try {
      await requestContext();
    } catch (error) {
      if (!(error instanceof Unauthenticated)) throw error;
      redirect(`/login?next=${encodeURIComponent(`/contracts/${id}`)}`);
    }
    notFound();
  }
  const doc = await loadDoc(id);
  if (doc.kind === 'forbidden') return <ForbiddenDetail />;
  // 案件成員（屋主、委託人）的縮減檢視（#952）
  if (doc.kind === 'member') return <ContractDocMember doc={doc.doc} />;
  // 沒有案件的合約（no_case）也是找不到：文件頁的麵包屑是「案件 › 文件」，沒有案件就沒有頁面可放。
  // 正式的建立流程一律先建案件、再建合約（createContract 的呼叫端都帶 case_id），資料庫重設後（ADR-0111）不會再出現，所以不另做去處。
  if (doc.kind !== 'ok') notFound();
  // notice 只認 NOTICES 的代碼，其他值忽略，不把網址上的文字直接顯示出來
  return <ContractDocNext doc={doc.doc} notice={typeof notice === 'string' && Object.hasOwn(NOTICES, notice) ? NOTICES[notice] : undefined} />;
}

/** 資料庫的文件頁。layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效。 */
async function loadDoc(id: string) {
  try {
    return await loadContractDoc(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}`)}`);
  }
}
