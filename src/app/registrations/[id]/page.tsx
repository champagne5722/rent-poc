import type { Metadata } from 'next';
import { notFound, redirect } from 'next/navigation';
import RegistrationDetail from '@/components/RegistrationDetail';
import { propertyHref } from '@/lib/properties/registration-display';
import { loadRegistrationDetail, type RegistrationDetailLoad } from '@/lib/registration-detail-load';
import { Unauthenticated } from '@/lib/request-context';
import ForbiddenRegistration from './ForbiddenRegistration';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('登錄申請') };

// 登錄申請詳情（MIL-221，ADR-0031）。資料在 server component 載入，RegistrationDetail 只管畫面與操作。
// 這一筆已成立為物件（或所有權已變更）時，導到 /properties/[id]。反過來，/properties/[id] 遇到登錄申請時導到這裡。
// 載入中的骨架畫面在 loading.tsx，找不到的畫面在 not-found.tsx。
export default async function RegistrationDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let result: RegistrationDetailLoad;
  try {
    result = await loadRegistrationDetail(id);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(`/registrations/${id}`)}`);
  }
  switch (result.kind) {
    case 'not_found':
      notFound();
    case 'forbidden':
      return <ForbiddenRegistration />;
    case 'property':
      redirect(propertyHref(id));
    case 'ok':
      return <RegistrationDetail registration={result.registration} />;
  }
}
