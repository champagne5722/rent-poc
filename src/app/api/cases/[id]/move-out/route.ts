import { NextRequest } from 'next/server';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { startMoveOut } from '@/lib/inspection-records';
import { parseMoveOutEndReason } from '@/lib/inspection-records/end-reason';
import { inHostOrgTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 發起退租（MIL-136，事實檔 F3）。案件從 active 進 move_out，走 dispatch() 的 start_move_out。
// 權限是 move_out.start：出租方與主辦組織的寫入角色。承租人沒有這個權限（ADR-0016 決議 7）。
// 代管案件的業者要委託範圍含點交才放行（MIL-212 資料段二）。委託管理案件沒有退租（409 not_applicable）。
// 案件進 move_out 之後，才能用 POST /api/cases/[id]/inspections 建退租點交（kind: 'move_out'）。
//
// 請求（#1038）：POST，本文選填，記下結束原因，寫進 move_out_started 事件（刪不掉，原因欄不要填個資）：
//   到期：`{ endReason: 'expiry' }`
//   提前終止：`{ endReason: 'early_termination', terminationDate: 'YYYY-MM-DD', reason: '1 到 200 字' }`
//   包租案件提前終止另加 `terminatedByLessor`（必填，是不是屋主提前終止），是 true 時另加 `knownOn`（知悉日，不得晚於今天）。
//   沒有本文時照舊發起，事件的 endReason 是 null。畫面必須送結束原因。
// 回應：200 { data: { state, subleaseNotice } }。state 平常是 'move_out'。
//   退租點交在更早之前就已經完成的舊資料（#1720），發起的當下會照規則重新評估並直接進結算中，這時 state 是 'settling'。
//   subleaseNotice 只在屋主提前終止包租時有值（R12）：`{ deadline, subleaseCaseIds, total }`，deadline 是知悉的次日起五日內的最後一天
//   （條例第 30 條第 1 項）。底下有還沒結束的轉租案件時，主辦組織收到站內通知。轉租案件不自動結束。其他情況是 null。
// 錯誤：400 結束原因格式有誤、400 out_of_term（終止日不在租期內）、400 terminated_by_required、400 known_on_required、
//       400 known_on_in_future；409 wrong_state（不在 active）；409 renewal_in_progress（有草稿或簽署中的續約案件，先放棄續約，#1475）。
//       400 與 409 只有通過授權的人看得到。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseMoveOutEndReason(await readJson(request));
  return inHostOrgTx('move_out.start', caseId, async (tx, rc) => {
    if (!parsed.ok) return jsonError(400, parsed.message, 'invalid_end_reason');
    const result = await startMoveOut(tx, { caseId, actorPartyId: rc.partyId, endReason: parsed.value });
    if (!result.ok) return moveOutFailureResponse(result.reason, 'start');
    // 發起之後可能已經照規則推進（#1720），回案件現在的狀態
    const state = (await getCase(tx, caseId))?.state ?? result.state;
    return jsonOk({ data: { state, subleaseNotice: 'subleaseNotice' in result ? result.subleaseNotice : null } });
  });
}
