import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { startMoveOut } from '@/lib/inspection-records';
import { parseMoveOutEndReason } from '@/lib/inspection-records/end-reason';
import { inHandlingOrgTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 發起退租（MIL-136，事實檔 F3）。案件從 active 進 move_out，走 dispatch() 的 start_move_out。
// 權限是 move_out.start：出租方與主辦組織的寫入角色。承租人沒有這個權限（ADR-0016 決議 7）。
// 代管案件的業者要委託範圍含點交才放行（MIL-212 資料段二）。委託管理案件沒有退租（409 not_applicable）。
// 案件進 move_out 之後，才能用 POST /api/cases/[id]/inspections 建退租點交（kind: 'move_out'）。
//
// 請求（#1038、#1786）：POST，本文選填，記下結束原因，寫進 move_out_started 事件（刪不掉，文字欄不要填個資）：
//   到期：`{ endReason: 'expiry' }`
//   雙方同意提前終止（租賃與轉租案件，#1786）：`{ endReason: 'mutual_termination', agreedOn: 'YYYY-MM-DD', terminationDate: 'YYYY-MM-DD', note?: '0 到 200 字' }`。
//     agreedOn 是雙方同意的日期，不得晚於今天；terminationDate 必須在租期內。事件記 `endReason: 'early_termination'`、`terminationKind: 'mutual_agreement'`、
//     `terminationDate`、`agreedOn`、`endReasonText`（補充說明）。經手方登記的是雙方談好的內容，系統沒有向另一方求證，也不計算補償。
//   提前終止（只剩包租案件）：`{ endReason: 'early_termination', terminationDate: 'YYYY-MM-DD', reason: '1 到 200 字', terminatedByLessor, knownOn? }`。
//     terminatedByLessor 必填（是不是屋主提前終止），是 true 時另加 `knownOn`（知悉日，不得晚於今天）。
//     租賃與轉租案件送這個值會被擋下：它分不出是一方通知還是雙方談好，不改寫成雙方同意。一方通知終止由 #1603 處理，還不能登記。
//   沒有本文時照舊發起，事件的 endReason 是 null。
// 回應：200 { data: { state: 'move_out', subleaseNotice } }。
//   subleaseNotice 只在屋主提前終止包租時有值（R12）：`{ deadline, subleaseCaseIds, total }`，deadline 是知悉的次日起五日內的最後一天
//   （條例第 30 條第 1 項）。底下有還沒結束的轉租案件時，主辦組織收到站內通知。轉租案件不自動結束。其他情況是 null。
// 錯誤：400 invalid_end_reason（格式有誤）、400 out_of_term（終止日不在租期內）、400 agreed_on_in_future、400 terminated_by_required、
//       400 known_on_required、400 known_on_in_future；422 early_termination_retired（租賃與轉租案件送舊的提前終止，回應寫明能選什麼）、
//       422 mutual_termination_not_available（包租案件）；409 wrong_state（不在 active）；
//       409 renewal_in_progress（有草稿或簽署中的續約案件，先放棄續約，#1475）。400、409 與 422 只有通過授權的人看得到。
// 換手之後由今天的經手方發起（inHandlingOrgTx，ADR-0122 決議 5）；前一手的回應和案件不存在相同。
// 終止日之後怎麼用：只從 getTerminationDate 讀（src/lib/case-store/termination-date.ts）。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseMoveOutEndReason(await readJson(request));
  return inHandlingOrgTx('move_out.start', caseId, async (tx, rc) => {
    if (!parsed.ok) return jsonError(400, parsed.message, 'invalid_end_reason');
    const result = await startMoveOut(tx, { caseId, actorPartyId: rc.partyId, endReason: parsed.value });
    if (!result.ok) return moveOutFailureResponse(result.reason, 'start');
    return jsonOk({ data: { state: result.state, subleaseNotice: 'subleaseNotice' in result ? result.subleaseNotice : null } });
  });
}
