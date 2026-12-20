import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { cancelMoveOut } from '@/lib/inspection-records';
import { inHostOrgTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 取消退租（MIL-136）。案件從 move_out 回 active，走 dispatch() 的 cancel_move_out。權限是 move_out.cancel，與發起退租同一批人。
// 退租點交是草稿時保留，待承租人確認時撤回（R10，#1038）；已確認或視為完成時不能取消（409 inspection_submitted）。
// 回應：200 { data: { state: 'active' } }。不在 move_out 回 409 wrong_state。

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inHostOrgTx('move_out.cancel', caseId, async (tx, rc) => {
    const result = await cancelMoveOut(tx, { caseId, actorPartyId: rc.partyId });
    return result.ok ? jsonOk({ data: { state: result.state } }) : moveOutFailureResponse(result.reason, 'cancel');
  });
}
