import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import InquiryList from '@/components/InquiryList';
import NoAccess from '@/components/page/NoAccess';
import { INQUIRY_TEXT } from '@/lib/inquiries/display';
import { loadInquiryList, type InquiryListLoad } from '@/lib/inquiries/page-load';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.inquiries) };

// 詢問列表（#763）。資料在 server component 載入，InquiryList 只管篩選。載入中的骨架畫面在同資料夾的 loading.tsx。
export default async function InquiriesPage() {
  let result: InquiryListLoad;
  try {
    result = await loadInquiryList();
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Finquiries');
  }
  if (result.kind === 'forbidden') return <NoAccess title={NAV_LABEL.inquiries} description={INQUIRY_TEXT.forbidden} />;
  return <InquiryList inquiries={result.inquiries} />;
}
