import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { termOverlapRefusalOf } from '@/lib/case-term-overlap';
import { jsonError, jsonOk } from '@/lib/http';
import { cancelMoveOut } from '@/lib/inspection-records';
import { inHandlingOrgTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 取消退租（MIL-136）。案件從 move_out 回 active，走 dispatch() 的 cancel_move_out。權限是 move_out.cancel，與發起退租同一批人。
// 退租點交是草稿時保留，待承租人確認時撤回（R10，#1038）；已確認或視為完成時不能取消（409 inspection_submitted）。
// 取消退租讓期間的終點延後（提前終止的終止日不再算數）。延後的那一段已有另一份簽署中或簽完的契約時，資料庫擋下整個交易，
// 回 409 term_overlap 與送簽相同的說明，案件留在退租中（#1605）。
// 回應：200 { data: { state: 'active' } }。不在 move_out 回 409 wrong_state。
// 終止日之後的應收期別已經取消時回 409 periods_cancelled（#1784）：取消應收期別不能復原，退租不能再取消。

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  try {
    return await inHandlingOrgTx('move_out.cancel', caseId, async (tx, rc) => {
      const result = await cancelMoveOut(tx, { caseId, actorPartyId: rc.partyId });
      return result.ok ? jsonOk({ data: { state: result.state } }) : moveOutFailureResponse(result.reason, 'cancel');
    });
  } catch (error) {
    const overlap = termOverlapRefusalOf(error);
    if (overlap) return jsonError(409, overlap.message, { extra: overlap.extra });
    throw error;
  }
}
