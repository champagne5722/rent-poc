import type { Metadata } from 'next';
import DemoSingle from '@/components/design-system-settings/DemoSingle';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 單欄版型的示範頁（#1132）。只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function DemoSinglePage() {
  const access = await openDesignSystem('/settings/design-system/templates/single');
  return <DemoSingle forbidden={access === 'forbidden'} />;
}
