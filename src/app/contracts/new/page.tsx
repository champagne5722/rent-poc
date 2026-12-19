import { redirect } from 'next/navigation';
import { parseNewCaseParams, PROPERTY_LIST_HREF } from '@/lib/property-case-entry';

// 舊的建立合約網址（#955）：`/contracts/new?property=<物件 ID>&kind=<案件種類>`。
// 新版的建立入口（#946）做好之前沒有建立頁。參數合法時導到那件資產的案件分頁，否則導到資產列表；
// 兩處都沒有建立案件的入口，所以不會有按了失敗的連結。
export default async function NewContractPage({ searchParams }: { searchParams: Promise<{ property?: string | string[]; kind?: string | string[]; request?: string | string[] }> }) {
  const params = parseNewCaseParams(await searchParams);
  redirect(params ? `/properties/${encodeURIComponent(params.propertyId)}?tab=cases` : PROPERTY_LIST_HREF);
}
