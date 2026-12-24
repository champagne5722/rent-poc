import type { Metadata } from 'next';
import PendingPrototype from '@/components/design-system-settings/PendingPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 原型裡連到、但還沒做原型的頁（#1354）：正式頁的網址接在 prototypes/ 後面，例如登錄物件送出後的 registrations/<id>。
// 已經有原型的頁（cases、documents、properties/new）的路由比這一頁優先。寫明「尚未製作」的暫用頁，比照 documents/[id]。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function PendingPrototypePage({ params }: { params: Promise<{ path: string[] }> }) {
  const { path } = await params;
  const access = await openDesignSystem(`/settings/design-system/prototypes/${path.map(encodeURIComponent).join('/')}`);
  return <PendingPrototype forbidden={access === 'forbidden'} path={path} />;
}
