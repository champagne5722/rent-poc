import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { startMoveOut } from '@/lib/inspection-records';
import { inHostOrgTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 發起退租（MIL-136，事實檔 F3）。案件從 active 進 move_out，走 dispatch() 的 start_move_out。
// 權限是 move_out.start：出租方與主辦組織的寫入角色。承租人沒有這個權限（ADR-0016 決議 7）。
// 代管案件的業者要委託範圍含點交才放行（MIL-212 資料段二）。委託管理案件沒有退租（409 not_applicable）。
// 案件進 move_out 之後，才能用 POST /api/cases/[id]/inspections 建退租點交（kind: 'move_out'）。
// 回應：200 { data: { state: 'move_out' } }。不在 active 回 409 wrong_state。

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inHostOrgTx('move_out.start', caseId, async (tx, rc) => {
    const result = await startMoveOut(tx, { caseId, actorPartyId: rc.partyId });
    return result.ok ? jsonOk({ data: { state: result.state } }) : moveOutFailureResponse(result.reason, 'start');
  });
}
