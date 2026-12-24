import type { Metadata } from 'next';
import ContractsPrototype from '@/components/design-system-settings/ContractsPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 擬約頁的原型（#1468），對應正式頁 /contracts/[id]/edit。從合約文件頁的「繼續編輯」與「送簽前還差」的連結進來。
// ?contract= 是從哪一筆合約文件頁來的（還差幾項或可以送簽），?method= 切換簽署方式，?state= 切換狀況。
// 只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function ContractDraftPrototypePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const { state, contract, method } = await searchParams;
  const access = await openDesignSystem(`/settings/design-system/prototypes/documents/${encodeURIComponent(id)}/edit`);
  return <ContractsPrototype forbidden={access === 'forbidden'} documentId={id} page="draft" params={{ state, contract, method }} />;
}
