import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { listOwnCaseHistoryOfCase } from '@/lib/case-history';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { inOrgTxAs } from '@/lib/org-route';

// 從自己主辦的案件讀出租履歷（#1576）。包租結案後業者讀不到房子，GET /api/properties/[id]/case-history 回 404，舊紀錄從這裡查。
// 內容是這件案件的租賃單位的履歷裡，自己組織主辦的那幾筆，含自己填的原因文字。別人主辦的一筆都不回，也看不出有沒有。
// 只給主辦組織的成員（含 viewer），任何案件狀態都能讀。案件的其他成員（屋主、承租人）、別的組織與不存在的案件，回應逐位元相同。
//   屋主讀履歷走 GET /api/properties/[id]/case-history。
// 只有讀取，不放寬「業者現在讀不讀得到房子」。
// 回應：200 { data: OwnCaseHistoryEntry[] }，新的在前。每筆比房子的履歷多租賃單位編號（rentalUnitId）。沒有結束的案件時是空陣列。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  return inOrgTxAs(async (tx) => {
    const grant = await authorize(tx, 'case.read_summary', { type: 'case', id });
    if (grant.via !== 'host_org') return caseNotFound();
    return jsonOk({ data: await listOwnCaseHistoryOfCase(tx, id) });
  });
}
