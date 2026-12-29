import { NextRequest } from 'next/server';
import { releaseCase, writeAsHostOrMember, type ReleaseCaseResult } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { periodsCloseBlockerResponse } from '@/lib/case-settlement/route-support';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { Unauthenticated } from '@/lib/request-context';

// 結束此案件（MIL-246，事實檔 2.4，ADR-0024 修訂）。委託管理結束（終止或到期）之後，底下進行中的代管租賃案件沒有人處理。
// 屋主或主辦組織的管理員按「結束此案件」，案件轉成已結案。不搬資料，不通知承租人，不選去向，不收備註。
// 款項與押金的交付、事務顛末報告在系統外處理。要在系統內繼續，從物件開新的租賃案件（承租人重簽）。
//
// 包租案件（MIL-257）：同一個 route 與資料函式，只有屋主（`lessor`）能結束。條件是包租租期的最後一天已過（沒填租期擋下），
// 而且這個物件沒有進行中的轉租案件。平台只記錄案件已結束，不判斷法律效力。
// 業者不處理時，屋主有這個出口。狀態在生效中、退租中或結算中。主辦組織的人員不能結束包租案件。
//
// 一個 route、一個資料函式、兩條路徑（寫法同 POST /api/cases/[id]/terminate）：
// - 主辦組織（受託的業者）的管理員：在組織脈絡內寫。屋主不上線時用。
// - 屋主：是案件成員（`lessor` 關係），寫的是業者組織的案件，走 withCaseMemberTx。
// 動作是 `case.release`：給代管租賃案件與包租案件。代管租賃案件在生效中（`active`）或退租中（`move_out`）才能結束，
// 包租案件在生效中、退租中或結算中才能結束。
// 「委託已無效」的條件由資料函式在案件所在的組織內判定（`registry.on_behalf_mandate` 回零列，與凍結規則同一個判定）。
// 包租案件的條件由資料函式的 `masterLeaseReleasable` 判定。
//
// 請求：POST，不需要本文。本文會被忽略。
// 回應：
//   200 `{ data: { state: 'closed' } }`。結束立刻生效。
//       代管租賃案件：案件事件是 `handed_over`，同交易寫 `case.release` 與 `case.unsettled_close` 稽核。
//       包租案件：案件事件是 `closed`，payload 是 `{ via: 'owner_release' }`，有結束的來源時加 `endSource`，同交易只寫 `case.release` 稽核。
//   409 `mandate_still_valid`：代管租賃案件的委託仍然有效，由業者照常處理。什麼都沒有寫。
//   409 `end_date_not_reached`：代管租賃案件記下的終止日還沒到（#1786），帶 terminationDate。什麼都沒有寫。
//   409 `master_lease_term_not_ended`：包租案件的租期還沒過，或沒填租期。什麼都沒有寫。
//   409 `sublease_in_progress`：包租案件的物件有進行中的轉租案件。固定文字，不帶案件 ID、次承租人與數量。什麼都沒有寫。
//   409 `periods_pending_cancellation`（#1784）：案件提前終止，終止日之後還有沒取消的應收期別。不看是誰按的。什麼都沒有寫。
//       error 寫出哪幾期、收了多少、誰可以取消、去哪裡按；另帶 terminationDate、periodKeys、allocated、cancelBy、callerCanCancel。
//       委託已失效的代管租賃與能結束的包租，屋主在退租中就能取消（POST /api/cases/[id]/ledger/cancel-periods），取消後再結束。
//   409 `termination_date_unusable`（#1784）：案件記的終止日用不了（資料異常），帶 problem（missing、unconfirmed、out_of_term）、terminationDate、termStart、termEnd。
//   409 `wrong_state`：案件的狀態不能結束（草稿、簽署中、已結案，代管租賃案件另加結算中）。
//   404：案件不存在、不是代管租賃案件或包租案件、沒有來源申請的舊包租案件、不是成員、承租人、別的屋主、viewer、staff，
//       回應逐位元相同。409 只有通過授權的人看得到，所以不洩漏案件存在。

const wrongState = () => jsonError(409, '案件目前的狀態不能結束', 'wrong_state');
const masterLeaseTermNotEnded = () => jsonError(409, '包租合約的租期還沒有屆滿，不能結束', 'master_lease_term_not_ended');
const subleaseInProgress = () => jsonError(409, '這個物件還有進行中的轉租案件，不能結束', 'sublease_in_progress');
const mandateStillValid = () => jsonError(409, '委託管理仍然有效，案件由業者處理，不能結束', 'mandate_still_valid');

function releaseResponse(result: ReleaseCaseResult): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  switch (result.reason) {
    case 'wrong_state':
      return wrongState();
    case 'mandate_still_valid':
      return mandateStillValid();
    case 'end_date_not_reached':
      return jsonError(409, `這件案件記下的終止日是 ${result.terminationDate}，還沒有到。這一天之前租約還沒結束，不能結束此案件；到了之後再按一次`, {
        extra: { code: 'end_date_not_reached', terminationDate: result.terminationDate },
      });
    case 'master_lease_term_not_ended':
      return masterLeaseTermNotEnded();
    case 'sublease_in_progress':
      return subleaseInProgress();
    case 'periods_blocked':
      return periodsCloseBlockerResponse(result.blocker, '結束此案件');
    case 'not_found':
      // 授權通過後不會發生，防禦用，回應與案件不存在相同
      return caseNotFound();
  }
}

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();

  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 營運者脈絡不是案件成員
  if (rc.kind === 'operator') return caseNotFound();

  const outcome = await writeAsHostOrMember<Response>(rc, {
    action: 'case.release',
    caseId,
    host: async (tx) => releaseResponse(await releaseCase(tx, caseId, { actorPartyId: rc.partyId, by: 'host_org' })),
    member: async (tx) => releaseResponse(await releaseCase(tx, tx.caseId, { actorPartyId: rc.partyId, by: 'lessor' })),
    stateBlocked: async () => wrongState(),
  });
  return outcome.kind === 'done' ? outcome.value : caseNotFound();
}
