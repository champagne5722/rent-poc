import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { termOverlapRefusalOf } from '@/lib/case-term-overlap';
import { jsonError, jsonOk } from '@/lib/http';
import { cancelMoveOut } from '@/lib/inspection-records';
import { inLessorSideTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 取消退租（MIL-136）。案件從 move_out 回 active，走 dispatch() 的 cancel_move_out。權限是 move_out.cancel，與發起退租同一批人
// （含代管案件自己做點交的屋主，#1603）。有終止通知的案件不能單方取消（409 termination_notice_served）。
// 退租點交是草稿時保留，待承租人確認時撤回（R10，#1038）；已確認或視為完成時不能取消（409 inspection_submitted）。
// 取消退租讓期間的終點延後（提前終止的終止日不再算數）。延後的那一段已有另一份簽署中或簽完的契約時，資料庫擋下整個交易，
// 回 409 term_overlap 與送簽相同的說明，案件留在退租中（#1605）。
// 回應：200 { data: { state: 'active' } }。不在 move_out 回 409 wrong_state。

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  try {
    return await inLessorSideTx('move_out.cancel', caseId, async (tx, actor) => {
      const result = await cancelMoveOut(tx, { caseId, actorPartyId: actor.partyId });
      return result.ok ? jsonOk({ data: { state: result.state } }) : moveOutFailureResponse(result.reason, 'cancel');
    });
  } catch (error) {
    const overlap = termOverlapRefusalOf(error);
    if (overlap) return jsonError(409, overlap.message, { extra: overlap.extra });
    throw error;
  }
}
