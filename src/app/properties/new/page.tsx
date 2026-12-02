import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import NoAccess from '@/components/page/NoAccess';
import PropertyNewPage from '@/components/PropertyNewPage';
import { loadPropertyRegisterAccess, type PropertyRegisterAccess } from '@/lib/property-register-load';
import { Unauthenticated } from '@/lib/request-context';

export const metadata: Metadata = { title: documentTitle('登錄物件') };

// 登錄物件（#273、#288）。權限是 property.manage，與物件列表頁首的「登錄物件」按鈕相同。沒有權限時只寫原因，沒有動作。
// 頁面不載入資料：登錄時沒有設備編輯器，不需要設備詞彙庫。
export default async function NewPropertyPage() {
  let access: PropertyRegisterAccess;
  try {
    access = await loadPropertyRegisterAccess();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Fproperties%2Fnew');
  }
  if (access.kind === 'forbidden') {
    return <NoAccess title="登錄物件" description={`目前的身分沒有登錄物件的權限。請從右上角切換身分，或回到${NAV_LABEL.properties}。`} />;
  }
  return <PropertyNewPage />;
}
