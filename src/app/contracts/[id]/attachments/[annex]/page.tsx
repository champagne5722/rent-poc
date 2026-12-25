import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import ContractAnnexNext from '@/components/contract-annex/ContractAnnexNext';
import { loadContractAnnex } from '@/lib/contract-annex/load';
import { requestContext } from '@/lib/current-request-context';
import { isUlid } from '@/lib/pg/ulid';
import ForbiddenDetail from '../../(detail)/ForbiddenDetail';
import { isAnnexKind, type AnnexKind } from '@/lib/contract-annex/view';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('合約附件') };

// 包租契約書的附件一（現況確認書）與附件三（出租人負擔修繕費用確認書）的填寫畫面（#862）。
// 只有新版，沒有舊版可退回。annex 是 condition（附件一）或 repair（附件三）。
// 一律讀資料庫（#986）：id 是合約的 ID，不是 ID 的網址：未登入導向登入，已登入是找不到。網址不帶 ?account=。
export default async function ContractAnnexPage({ params }: { params: Promise<{ id: string; annex: string }> }) {
  const { id, annex } = await params;
  if (!isAnnexKind(annex)) notFound();
  if (!isUlid(id)) {
    // 沒登入先導向登入，登入後才知道是不是找不到（做法同案件詳情）
    try {
      await requestContext();
    } catch (error) {
      if (!(error instanceof Unauthenticated)) throw error;
      redirect(`/login?next=${encodeURIComponent(`/contracts/${encodeURIComponent(id)}/attachments/${annex}`)}`);
    }
    notFound();
  }
  return <ContractAnnexDbPage id={id} annex={annex} />;
}

/** 資料庫的合約（#862）：id 是合約的 ID。包租契約書範本 v4 以上才有附件，其他合約是找不到。沒登入時導向登入頁。 */
async function ContractAnnexDbPage({ id, annex }: { id: string; annex: AnnexKind }) {
  let loaded;
  try {
    loaded = await loadContractAnnex(id, annex);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/contracts/${id}/attachments/${annex}`)}`);
  }
  if (loaded.kind === 'forbidden') return <ForbiddenDetail />;
  if (loaded.kind === 'not_found') notFound();
  return <ContractAnnexNext key={`${loaded.view.id}-${annex}`} view={loaded.view} />;
}
