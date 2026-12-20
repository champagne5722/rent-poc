import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { jsonError, jsonOk } from '@/lib/http';
import { confirmInspection } from '@/lib/inspection-records';
import { idsOf, recordNotFound, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';
import { toTenantInspectionView } from '@/lib/tenant';
import { caseNotFound, inTenantContext } from '@/lib/tenant/route';

// 承租人確認點交紀錄（MIL-135，ADR-0051 決議 3）。固定的 repository 方法，經 withCaseMemberTx，動作 inspection.confirm
// （案件在 active 或 move_out）。承租人只寫得到自己的案件。
// 多位承租人時全部確認才算完成：每位承租人各確認一次，最後一位確認後紀錄進入已確認。
// 已經確認過的承租人再按一次不報錯（200，alreadyConfirmed 為真）。平台沒有代為確認的路徑。
// 承租人在現場當面確認時，由出租方或主辦組織記錄「現場確認」（POST /api/cases/[id]/inspections/[inspectionId]/on-site-confirm，R6），確認列的方式是 on_site。
// 紀錄不在待承租人確認（草稿或已確認）回 409 invalid_transition。承租人讀不到草稿，所以草稿回 404。
// 退租點交全部確認後（MIL-136），租賃自管與包租案件的案件進 settling，回應的 caseAdvanced 為真。
// 租賃代管與轉租案件要等點交證明完成（MIL-138），caseAdvanced 是 false。
// 回應：200 { data: { view: TenantInspectionView, alreadyConfirmed, completed, caseAdvanced } }。view 經白名單 mapper（MIL-141）。

export async function POST(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '') return caseNotFound();
  return inTenantContext(async (rc) => {
    const result = await withCaseMemberTx(rc, { caseId: ids.caseId, action: 'inspection.confirm' }, (tx) => confirmInspection(tx, ids.inspectionId));
    if (result.ok) return jsonOk({ data: { view: toTenantInspectionView(result.view, rc.partyId), alreadyConfirmed: result.alreadyConfirmed, completed: result.completed, caseAdvanced: result.advance?.advanced === true } });
    if (result.reason === 'not_found') return recordNotFound();
    if (result.reason === 'not_a_lessee') return caseNotFound();
    return jsonError(409, '這份點交紀錄現在不能確認', 'invalid_transition');
  });
}
