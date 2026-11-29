import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { jsonOk } from '@/lib/http';
import { listInspectionsForLessee } from '@/lib/inspection-records';
import { toTenantInspectionView } from '@/lib/tenant';
import { caseIdOf, caseNotFound, inTenantContext, type CaseRouteCtx } from '@/lib/tenant/route';

// 承租人讀案件的點交紀錄（MIL-135）。成員資格與案件狀態由 withCaseMemberTx 檢查（動作 inspection.read，結案後仍可讀）。
// 承租人與共同承租人讀得到已送出的紀錄，讀不到草稿。出租人、屋主等關係的 party 不得從這裡讀（回 404）。
// 回應：200 { data: TenantInspectionView[] }。經白名單 mapper（MIL-141），沒有別人的 party ID：確認進度只有 isMe 標示哪一列是自己。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inTenantContext(async (rc) => {
    const views = await withCaseMemberTx(rc, { caseId, action: 'inspection.read' }, (tx) => listInspectionsForLessee(tx));
    return jsonOk({ data: views.map((v) => toTenantInspectionView(v, rc.partyId)) });
  });
}
