import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import OwnerRequestDetail from '@/components/mandate-requests/OwnerRequestDetail';
import PracticeRequestDetail from '@/components/mandate-requests/PracticeRequestDetail';
import NoAccess from '@/components/page/NoAccess';
import { loadRequestDetail, type RequestDetailLoad } from '@/lib/mandate-requests/page-load';
import { Unauthenticated } from '@/lib/request-context';
import RequestNotFound from './RequestNotFound';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('申請詳情') };

// 申請詳情（MIL-206 畫面段）。站內通知的連結指到這裡。業者與屋主共用路徑，依組織的種類顯示各自的內容。
// 不是自己的申請與不存在的申請，畫面相同。
// 業者自己的代辦申請在送出之前導向進度頁（MIL-263 段一）。
export default async function RequestDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let result: RequestDetailLoad;
  try {
    result = await loadRequestDetail(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/requests/${id}`)}`);
  }
  switch (result.kind) {
    case 'forbidden':
      return <NoAccess title="申請詳情" description="目前的身分不是業者或屋主的組織。請從左上角切換身分。" />;
    case 'proxy':
      redirect(`/requests/proxy/${result.id}`);
    case 'not_found':
      return <RequestNotFound />;
    case 'owner':
      return <OwnerRequestDetail initial={result.request} options={result.options} canEnd={result.canEnd} caseId={result.caseId} consentUnits={result.consentUnits} contractSent={result.contractSent} />;
    case 'practice':
      return (
        <PracticeRequestDetail
          request={result.request}
          isAdmin={result.isAdmin}
          canDraft={result.canDraft}
          canReissueLink={result.canReissueLink}
          candidates={result.candidates}
          managerName={result.managerName}
          managerCertificateNo={result.managerCertificateNo}
          unitMarks={result.unitMarks}
          principal={result.principal}
          cases={result.cases}
        />
      );
  }
}
