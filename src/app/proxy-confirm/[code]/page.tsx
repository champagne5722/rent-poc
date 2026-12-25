import type { Metadata } from 'next';
import ProxyConfirmPage from '@/components/proxy-confirm/ProxyConfirmPage';
import { documentTitle } from '@/lib/nav/labels';

// 代辦申請的公開確認頁（MIL-258 畫面段乙）。屋主沒有帳號，打開連結時沒有登入，所以不套後台殼層（見 src/lib/auth/auth-screens.ts）。
// 頁面的資料在 client 端向 GET /api/proxy-confirm/<碼> 取得。server 端不讀資料，也不判斷碼有沒有效，
// 因此頁面本身對所有的碼都回同一份外殼，不透露碼的狀態。
// 碼在網址裡：不讓搜尋引擎收錄，也不讓瀏覽器把網址當 Referer 送出去。標題不含任何申請資料。
export const metadata: Metadata = {
  title: documentTitle('確認代辦申請'),
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function ProxyConfirmRoute({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <ProxyConfirmPage code={code} />;
}
