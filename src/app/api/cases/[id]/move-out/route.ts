import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { startMoveOut } from '@/lib/inspection-records';
import { parseMoveOutEndReason } from '@/lib/inspection-records/end-reason';
import { inLessorSideTx, moveOutFailureResponse } from '@/lib/inspection-records/route-support';

// 發起退租（MIL-136，事實檔 F3）。案件從 active 進 move_out，走 dispatch() 的 start_move_out。
// 權限是 move_out.start：出租方與主辦組織的寫入角色。承租人沒有這個權限（ADR-0016 決議 7）。
// 代管案件的業者要委託範圍含點交才放行（MIL-212 資料段二）；業者不能代辦點交時由屋主發起（#1603）。委託管理案件沒有退租（409 not_applicable）。
// 案件進 move_out 之後，才能用 POST /api/cases/[id]/inspections 建退租點交（kind: 'move_out'）。
//
// 這個入口只留兩種結束（#1603，規格 #1585）。一方通知終止不從這裡走，要登記終止通知（POST /api/cases/[id]/termination-notices，
// 要有依據、送達日與證明），送達後案件自動進退租中。結束原因寫進 move_out_started 事件（刪不掉，原因欄不要填個資）：
//   租期到期：`{ endReason: 'expiry' }`。到期前 30 天起才能發起。
//   雙方同意提前終止：`{ endReason: 'mutual_termination', terminationDate: 'YYYY-MM-DD', reason: '1 到 200 字', agreedOn: 'YYYY-MM-DD' }`。
//     agreedOn 是雙方同意的日期，不得晚於今天。事件記 `endReason: 'early_termination'` 加 `terminationKind: 'mutual_agreement'`。
//   已經有終止通知的案件：結束原因一律照通知，本文的 endReason 不採用（送雙方同意會被擋下）。事件記 `terminationKind: 'notice'`、通知的編號與依據。
//     用途是通知已送達、案件還留在生效中的時候，由人推進：終止日已過，或沒有入住點交紀錄而承租人其實已經入住。
//   選填 `movedInWithoutRecord: true`：經手方聲明承租人已經入住，只是沒有入住點交紀錄。有終止通知而終止日還沒過時，
//     沒有入住的紀錄就要這個聲明，而且租期必須已經開始；事件記 `movedInDeclared: true`。到期與雙方同意不看入住。
// 回應：200 { data: { state: 'move_out', subleaseNotice } }。
//   subleaseNotice 只在屋主通知終止包租時有值：`{ deadline, subleaseCaseIds, total }`。deadline 是知悉（送達）的次日起五日內的最後一天
//   （條例第 30 條第 1 項），站內通知在登記終止通知當下已經發給業者，這裡不重複發。轉租案件不自動結束。
//   其他情況是 null，含雙方同意提前終止（條例第 30 條第 1 項寫的是出租人提前終止）。
// 錯誤：400 結束原因格式有誤（invalid_end_reason）、400 end_reason_required（沒有通知也沒有說是哪一種）、400 out_of_term、400 agreed_on_in_future；
//       422 termination_notice_required（送舊的 `early_termination`：回應寫明一方通知與雙方同意各自怎麼做）；
//       409 term_not_ending（離租期迄日還超過 30 天，帶 termEnd）、409 termination_notice_exists（帶 terminationDate）、
//       409 not_moved_in、409 termination_before_term_start、409 wrong_state（不在 active）、
//       409 renewal_in_progress（有草稿或簽署中的續約案件，先放棄續約，#1475）、409 handler_records（屋主送出，但業者能代辦點交）。
//       400、409 與 422 只有通過授權的人看得到。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseMoveOutEndReason(await readJson(request));
  return inLessorSideTx('move_out.start', caseId, async (tx, actor) => {
    if (!parsed.ok) return jsonError(400, parsed.message, 'invalid_end_reason');
    const result = await startMoveOut(tx, { caseId, actorPartyId: actor.partyId, endReason: parsed.value, movedInWithoutRecord: parsed.movedInWithoutRecord });
    if (!result.ok) return moveOutFailureResponse(result.reason, 'start', result);
    return jsonOk({ data: { state: result.state, subleaseNotice: 'subleaseNotice' in result ? result.subleaseNotice : null } });
  });
}
