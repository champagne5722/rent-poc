import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import InquiryDetail from '@/components/InquiryDetail';
import NoAccess from '@/components/page/NoAccess';
import { INQUIRY_TEXT } from '@/lib/inquiries/display';
import { loadInquiryDetail, type InquiryDetailLoad } from '@/lib/inquiries/page-load';
import { documentTitle } from '@/lib/nav/labels';
import { Unauthenticated } from '@/lib/request-context';
import InquiryNotFound from './InquiryNotFound';

export const metadata: Metadata = { title: documentTitle('詢問詳情') };

// 詢問詳情（#763）。站內通知的連結指到這裡。格式錯誤、別的組織的與不存在的詢問，畫面相同。
export default async function InquiryDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let result: InquiryDetailLoad;
  try {
    result = await loadInquiryDetail(id);
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/inquiries/${id}`)}`);
  }
  switch (result.kind) {
    case 'forbidden':
      return <NoAccess title="詢問詳情" description={INQUIRY_TEXT.forbidden} />;
    case 'not_found':
      return <InquiryNotFound />;
    case 'ok':
      return <InquiryDetail inquiry={result.inquiry} canManage={result.canManage} />;
  }
}
