import { redirect } from 'next/navigation';
import { parseNewCaseParams, PROPERTY_LIST_HREF } from '@/lib/property-case-entry';

// 舊的建立合約網址（#955）：`/contracts/new?property=<物件 ID>&kind=<案件種類>`。
// 新版沒有獨立的建立頁（#946）：建立入口在資產列表、資產詳情與案件列表的對話框。參數合法時導到那件資產的案件分頁，
// 否則導到資產列表，使用者從那裡的入口建立。
export default async function NewContractPage({ searchParams }: { searchParams: Promise<{ property?: string | string[]; kind?: string | string[]; request?: string | string[] }> }) {
  const params = parseNewCaseParams(await searchParams);
  redirect(params ? `/properties/${encodeURIComponent(params.propertyId)}?tab=cases` : PROPERTY_LIST_HREF);
}
