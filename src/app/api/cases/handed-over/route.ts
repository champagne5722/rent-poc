import { authorize } from '@/lib/authorize';
import { listHandedOverCases } from '@/lib/case-custody-record';
import { jsonOk } from '@/lib/http';
import { inOrgTx } from '@/lib/org-route';

// 經手過、今天不再經手的案件清單（#1593，ADR-0122 決議 4）。標題、種類與狀態是迄日那一刻的，之後的變動看不到。
// 組織的任何角色都能讀，和案件清單相同。今天還在經手的案件不在這裡，在案件清單。
// 回應：200 { data: HandedOverCaseSummary[] }，最近結束經手的在前。沒有時是空陣列。
export async function GET() {
  return inOrgTx(async (tx) => {
    await authorize(tx, 'case.read_handed_over', { type: 'org' });
    return jsonOk({ data: await listHandedOverCases(tx) });
  });
}
