import { NextRequest } from 'next/server';
import { releaseCase, writeAsHostOrMember, type ReleaseCaseResult } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { Unauthenticated } from '@/lib/request-context';

// 結束此案件（MIL-246，事實檔 2.4，ADR-0024 修訂）。委託管理結束（終止或到期）之後，底下進行中的代管租賃案件沒有人處理。
// 屋主或主辦組織的管理員按「結束此案件」，案件轉成已結案。不搬資料，不通知承租人，不選去向，不收備註。
// 款項與押金的交付、事務顛末報告在系統外處理。要在系統內繼續，從物件開新的租賃案件（承租人重簽）。
//
// 一個 route、一個資料函式、兩條路徑（寫法同 POST /api/cases/[id]/terminate）：
// - 主辦組織（受託的業者）的管理員：在組織脈絡內寫。屋主不上線時用。
// - 屋主：是案件成員（`lessor` 關係），寫的是業者組織的案件，走 withCaseMemberTx。
// 動作是 `case.release`：只給代管租賃案件，案件在生效中（`active`）或退租中（`move_out`）才能結束。
// 「委託已無效」的條件由資料函式在案件所在的組織內判定（`registry.on_behalf_mandate` 回零列，與凍結規則同一個判定）。
//
// 請求：POST，不需要本文。本文會被忽略。
// 回應：
//   200 `{ data: { state: 'closed' } }`。結束立刻生效。案件事件是 `handed_over`，同交易寫 `case.release` 與 `case.unsettled_close` 稽核。
//   409 `mandate_still_valid`：委託仍然有效，由業者照常處理。什麼都沒有寫。
//   409 `wrong_state`：案件不在生效中或退租中（草稿、簽署中、結算中、已結案）。
//   404：案件不存在、不是代管租賃案件、不是成員、承租人、別的屋主、viewer、staff，回應逐位元相同。
//   409 只有通過授權的人看得到，所以不洩漏案件存在。

const wrongState = () => jsonError(409, '案件必須在生效中或退租中，才能結束', 'wrong_state');
const mandateStillValid = () => jsonError(409, '委託管理仍然有效，案件由業者處理，不能結束', 'mandate_still_valid');

function releaseResponse(result: ReleaseCaseResult): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  switch (result.reason) {
    case 'wrong_state':
      return wrongState();
    case 'mandate_still_valid':
      return mandateStillValid();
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
