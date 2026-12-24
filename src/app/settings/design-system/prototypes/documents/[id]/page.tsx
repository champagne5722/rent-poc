import type { Metadata } from 'next';
import CasesPrototype from '@/components/design-system-settings/CasesPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 案件詳情原型（#1353）的文件項目連到這裡：合約文件頁還沒做，寫明「尚未製作」的暫用頁。
// 代號原樣傳下去，由 prototypeDocument 解碼一次（解不開時當成找不到）。這個檔只選主元件並傳資料（G5）。
export default async function DocumentPrototypePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const access = await openDesignSystem(`/settings/design-system/prototypes/documents/${encodeURIComponent(id)}`);
  return <CasesPrototype forbidden={access === 'forbidden'} documentId={id} />;
}
