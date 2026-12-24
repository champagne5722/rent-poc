import type { Metadata } from 'next';
import ContractsPrototype from '@/components/design-system-settings/ContractsPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 合約文件頁的原型（#1468）：案件詳情原型（#1353）的文件項目連到這裡，代號是「案件代號~文件項目」。
// ?contract= 切換合約狀態，?state= 切換狀況，?tab= 開哪個頁籤。不是租賃契約的文件項目仍是寫明「尚未製作」的暫用頁。
// 代號原樣傳下去，由資料模組解碼一次。只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function DocumentPrototypePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const { state, contract, method, tab, sent, copied } = await searchParams;
  const access = await openDesignSystem(`/settings/design-system/prototypes/documents/${encodeURIComponent(id)}`);
  return <ContractsPrototype forbidden={access === 'forbidden'} documentId={id} page="doc" params={{ state, contract, method, tab, sent, copied }} />;
}
