import type { Metadata } from 'next';
import ConsentLinkPage from '@/components/sublease-consent-link/ConsentLinkPage';
import { documentTitle } from '@/lib/nav/labels';

// 附件二的合約交付連結頁（#1053）。次承租人沒有帳號，打開連結時沒有登入，所以不套後台殼層（src/lib/auth/auth-screens.ts）。
// server 端不讀資料，對所有的碼都回同一份外殼，不透露碼的狀態。碼在網址裡：不收錄、不送 Referer。
export const metadata: Metadata = {
  title: documentTitle('轉租同意確認書'),
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function SubleaseConsentRoute({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <ConsentLinkPage code={code} />;
}
