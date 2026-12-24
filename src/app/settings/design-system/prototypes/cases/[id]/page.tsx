import type { Metadata } from 'next';
import CasesPrototype from '@/components/design-system-settings/CasesPrototype';
import { openDesignSystem } from '@/lib/design-system/access';
import { NAV_LABEL, documentTitle } from '@/lib/nav/labels';

export const metadata: Metadata = { title: documentTitle(NAV_LABEL.designSystem) };

// 案件詳情的原型（#1353）。?state= 切換狀況（欄位沒有值、資料很長、案件成員身分、沒有權限、找不到、載入中、載入失敗），?tab= 開哪個頁籤。
// cases/new 是案件列表加上打開的「新增案件」對話框（#1354），那時 ?state= 是對話框的狀況。只有平台營運者身分能開啟；權限在伺服器端判斷。這個檔只選主元件並傳資料（G5）。
export default async function CasePagePrototypePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await params;
  const { state, tab, viewer } = await searchParams;
  const access = await openDesignSystem(`/settings/design-system/prototypes/cases/${encodeURIComponent(id)}`);
  return <CasesPrototype forbidden={access === 'forbidden'} caseId={id} state={state} tab={tab} viewer={viewer} />;
}
