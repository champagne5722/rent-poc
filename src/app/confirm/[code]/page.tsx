import type { Metadata } from 'next';
import ConfirmPage from '@/components/paper-confirm/ConfirmPage';
import { documentTitle } from '@/lib/nav/labels';

// 紙本簽署的公開確認頁（MIL-250 畫面段乙）。對方沒有帳號，打開連結時沒有登入，所以不套後台殼層（見 src/lib/auth/auth-screens.ts）。
// 頁面的資料在 client 端向 GET /api/paper-confirm/<碼> 取得。server 端不讀資料，也不判斷碼有沒有效，
// 因此頁面本身對所有的碼都回同一份外殼，不透露碼的狀態。
// 碼在網址裡：不讓搜尋引擎收錄，也不讓瀏覽器把網址當 Referer 送出去。標題不含任何契約資料。
export const metadata: Metadata = {
  title: documentTitle('確認契約'),
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default async function PaperConfirmRoute({ params }: { params: Promise<{ code: string }> }) {
  const { code } = await params;
  return <ConfirmPage code={code} />;
}
