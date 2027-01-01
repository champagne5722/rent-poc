import { NextRequest } from 'next/server';
import { membershipLostResponse } from '@/lib/authorize';
import { terminateMandate, writeAsHostOrMember, type TerminatedBy } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { parseTerminateReason, type ParsedTerminateReason } from '@/lib/mandate-terminate-rules';
import { Unauthenticated } from '@/lib/request-context';

// 終止委託管理與委託租賃（MIL-245，事實檔 3.3；委託租賃 #1039）。一個 route、一個資料函式、兩條路徑：
// - 受託的業者（主辦組織）的管理員：在組織脈絡內寫。
// - 委託人（屋主）：是案件成員，寫的是業者組織的案件，走 withCaseMemberTx，與 mandator-contact 相同。
// 動作是 `mandate.terminate`：案件在生效中（`active`）才能終止，業者只有 `admin`，委託人是 `mandator` 關係。
// 委託租賃案件的授權事實與委託管理相同（src/lib/authorize/load-facts.ts），規則不另訂。
// 依據：民法第 549 條第 1 項，委任的任何一方得隨時終止。委託租賃終止時，經紀業者憑它的刊登在同一個交易下架
// （觸發器 case_terms_unlist，ADR-0106 決議 9），租賃單位的履歷記提前終止與原因（migration 0401）。
//
// 請求：POST，本文 `{ reason }`，1 到 200 個字（字元）。原因會寫進案件事件而且刪不掉，兩邊的案件頁都看得到。
//   畫面必須在原因欄提示不要填個人資料，文字與規則在 `src/lib/mandate-terminate-rules.ts`（畫面段與伺服器共用）。
// 回應：
//   200 `{ data: { state: 'terminated' } }`。終止立刻生效，沒有終止日。受託人在連結案件的成員有效期關閉，代操作被拒，屋主收到站內通知。
//   400 原因格式有誤。只有通過授權的人看得到，所以不洩漏案件存在。
//   409 `wrong_state`：案件不在生效中（草稿、簽署中，或已經終止、到期）。只有通過授權的人看得到。
//   404：案件不存在、不是委託管理或委託租賃案件、不是成員、承租人、別的屋主、viewer 與 staff，回應逐位元相同。
// 平台只記錄終止，不判斷終止的事由合不合法。

const wrongState = () => jsonError(409, '委託案件不在生效中，不能終止', 'wrong_state');

/** 已通過授權（或只差案件狀態）的人：先看請求格式，再看狀態。 */
function stateDenialResponse(parsed: ParsedTerminateReason): Response {
  return parsed.ok ? wrongState() : jsonError(400, parsed.message);
}

export async function POST(request: NextRequest, ctx: CaseRouteCtx): Promise<Response> {
  return post(request, ctx).catch(membershipLostResponse);
}

async function post(request: NextRequest, { params }: CaseRouteCtx): Promise<Response> {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseTerminateReason(await readJson(request));

  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 營運者脈絡不是案件成員
  if (rc.kind === 'operator') return caseNotFound();

  // 兩條路徑的授權與寫入骨架在 writeAsHostOrMember。這裡只決定 by 與請求格式的回應
  const outcome = await writeAsHostOrMember<Response>(rc, {
    action: 'mandate.terminate',
    caseId,
    host: async (tx) => {
      if (!parsed.ok) return jsonError(400, parsed.message);
      return terminateResponse(await terminateMandate(tx, caseId, { reason: parsed.reason, actorPartyId: rc.partyId, by: 'host_org' }));
    },
    member: async (tx) => {
      if (!parsed.ok) return jsonError(400, parsed.message);
      const by: TerminatedBy = 'mandator';
      return terminateResponse(await terminateMandate(tx, tx.caseId, { reason: parsed.reason, actorPartyId: rc.partyId, by }));
    },
    stateBlocked: async () => stateDenialResponse(parsed),
  });
  return outcome.kind === 'done' ? outcome.value : caseNotFound();
}

function terminateResponse(result: Awaited<ReturnType<typeof terminateMandate>>): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  // not_found：授權通過後不會發生，防禦用，回應與案件不存在相同
  return result.reason === 'wrong_state' ? wrongState() : caseNotFound();
}
