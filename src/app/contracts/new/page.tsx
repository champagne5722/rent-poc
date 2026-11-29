import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { loadPropertyDetail, type PropertyDetailLoad } from '@/lib/property-detail-load';
import { newCaseHref, parseNewCaseParams, PROPERTY_LIST_HREF } from '@/lib/property-case-entry';
import { Unauthenticated } from '@/lib/request-context';
import NewContractWizard from './NewContractWizard';

export const metadata: Metadata = { title: '建立合約｜租房雲端管理平台' };

// 建約精靈第一步（規格 §7，MIL-209）：物件與案件種類由入口帶入，精靈不再選物件。
// 入口參數：`/contracts/new?property=<物件 ID>&kind=<案件種類>`，案件種類是 lease、master_lease、sublease。
// 沒帶參數、參數不合法、物件看不到（別的組織的、不存在的、沒有權限的，對外是同一種情況）：導到物件列表。
// 委託管理合約不從這裡建立：業者從已接受的申請擬約（MIL-212），`kind=management` 與其他不合法的參數一樣導到物件列表。
// 包租案件另有 `request=<申請 ID>`（MIL-210 畫面段）：業者因為住宅包租申請持有的物件，建案時必須帶來源申請，精靈送出時放進 `request_id`。
// 建立草稿後進 /contracts/[id]/edit 續走後三步。
export default async function NewContractPage({ searchParams }: { searchParams: Promise<{ property?: string | string[]; kind?: string | string[]; request?: string | string[] }> }) {
  const raw = await searchParams;
  const params = parseNewCaseParams(raw);
  if (!params) redirect(PROPERTY_LIST_HREF);

  let result: PropertyDetailLoad;
  try {
    result = await loadPropertyDetail(params.propertyId);
  } catch (error) {
    // layout 只在整頁載入時檢查登入，client 端換頁時 session 可能已失效
    if (!(error instanceof Unauthenticated)) throw error;
    redirect(`/login?next=${encodeURIComponent(newCaseHref(params.propertyId, params.kind, params.requestId))}`);
  }
  // 平台營運者的組織沒有物件，也不建案件
  if (result.kind !== 'ok' || result.orgKind === 'platform') redirect(PROPERTY_LIST_HREF);

  return <NewContractWizard property={result.property} kind={params.kind} orgKind={result.orgKind} brokerChoice={result.brokerChoice} requestId={params.requestId} />;
}
