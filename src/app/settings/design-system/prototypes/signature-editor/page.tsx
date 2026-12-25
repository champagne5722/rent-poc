import type { Metadata } from 'next';
import SignatureEditorPrototype from '@/components/design-system-settings/SignatureEditorPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { SIGNATURE_EDITOR_HREF } from '@/lib/design-system/prototype-signature-editor';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 簽名框編輯器的示範頁（#1536）。?state= 狀況（empty、long、overlap、stale、readonly、preview、loading、error）。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function SignatureEditorPrototypePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { state } = await searchParams;
  const access = await openDesignSystem(SIGNATURE_EDITOR_HREF);
  return <SignatureEditorPrototype state={state} forbidden={access === 'forbidden'} />;
}
