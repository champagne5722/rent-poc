import { redirect } from 'next/navigation';
import { parseNewCaseParams, PROPERTY_LIST_HREF } from '@/lib/property-case-entry';

// 舊的建立合約網址（#955）：`/contracts/new?property=<物件 ID>&kind=<案件種類>`，包租另有 `request=<申請 ID>`。
// 新版沒有獨立的建立頁（#946、#947）：建立入口是對話框。參數合法時導到那件資產的詳情並開對話框（create 帶案件種類與來源申請），
// 否則導到資產列表，使用者從那裡的入口建立。
export default async function NewContractPage({ searchParams }: { searchParams: Promise<{ property?: string | string[]; kind?: string | string[]; request?: string | string[] }> }) {
  const params = parseNewCaseParams(await searchParams);
  if (!params) redirect(PROPERTY_LIST_HREF);
  const query = new URLSearchParams({ tab: 'cases', create: params.kind });
  if (params.requestId) query.set('request', params.requestId);
  redirect(`${PROPERTY_LIST_HREF}/${encodeURIComponent(params.propertyId)}?${query.toString()}`);
}
