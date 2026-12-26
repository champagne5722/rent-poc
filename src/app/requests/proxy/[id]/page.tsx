import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import NoAccess from '@/components/page/NoAccess';
import ProxyRequestDetail from '@/components/proxy-requests/ProxyRequestDetail';
import ProxyRequestNotFound from '@/components/proxy-requests/ProxyRequestNotFound';
import { loadProxyRequestDetail, type ProxyRequestDetailLoad } from '@/lib/proxy-requests/page-load';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('代辦申請') };

// 代辦申請的進度（MIL-258 畫面段甲）。只有業者組織能看。不是自己的、一般申請與不存在的申請，畫面相同。
export default async function ProxyRequestPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let result: ProxyRequestDetailLoad;
  try {
    result = await loadProxyRequestDetail(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/requests/proxy/${id}`)}`);
  }
  switch (result.kind) {
    case 'forbidden':
      return <NoAccess title="代辦申請" description="只有代管業者或包租業者的組織能查看代辦申請。請從左上角切換身分。" />;
    case 'not_found':
      return <ProxyRequestNotFound />;
    case 'ok':
      return <ProxyRequestDetail request={result.request} />;
  }
}
