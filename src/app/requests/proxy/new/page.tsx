import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import NoAccess from '@/components/page/NoAccess';
import ProxyRequestNewPage from '@/components/proxy-requests/ProxyRequestNewPage';
import { loadProxyCreatableKinds, type ProxyCreatableKindsLoad } from '@/lib/proxy-requests/page-load';
import { Unauthenticated } from '@/lib/request-context';
import { documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle('建立代辦申請') };

// 業者替屋主建立代辦申請（MIL-258 畫面段甲）。只有業者組織的 admin 與 staff 能開。
// 已驗證的業別決定能選哪些種類，都沒有時畫面說明要先完成業別的核對。
export default async function NewProxyRequestPage() {
  let result: ProxyCreatableKindsLoad;
  try {
    result = await loadProxyCreatableKinds();
  } catch (error) {
    if (!(error instanceof Unauthenticated)) throw error;
    redirect('/login?next=%2Frequests%2Fproxy%2Fnew');
  }
  if (result.kind === 'forbidden') {
    return <NoAccess title="建立代辦申請" description="只有代管業者或包租業者的組織能建立代辦申請。請從左上角切換身分，或請組織管理員協助。" />;
  }
  return <ProxyRequestNewPage creatableKinds={result.creatableKinds} />;
}
