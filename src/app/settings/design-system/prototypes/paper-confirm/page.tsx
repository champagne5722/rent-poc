import type { Metadata } from 'next';
import PaperConfirmPrototype from '@/components/design-system-settings/PaperConfirmPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { PAPER_CONFIRM_HREF } from '@/lib/design-system/prototype-paper-confirm';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 紙本簽署確認頁的示範頁（#1537）。?state= 狀況（no-address、long、loading、invalid、failed、submit-failed、stale）。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function PaperConfirmPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state } = await searchParams;
  const access = await openDesignSystem(PAPER_CONFIRM_HREF);
  return <PaperConfirmPrototype state={state} forbidden={access === 'forbidden'} />;
}
