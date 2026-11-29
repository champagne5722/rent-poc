import { NextRequest } from 'next/server';
import { checkAccess, Forbidden, forbiddenResponse } from '@/lib/authorize';
import { terminateMandate, withCaseMemberTx, type CaseMemberTx, type TerminatedBy } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { parseTerminateReason, type ParsedTerminateReason } from '@/lib/mandate-terminate-rules';
import { inOrgTxAs } from '@/lib/org-route';
import { Unauthenticated } from '@/lib/request-context';

// 終止委託管理（MIL-245，事實檔 3.3）。一個 route、一個資料函式、兩條路徑：
// - 受託的業者（主辦組織）的管理員：在組織脈絡內寫。
// - 委託人（屋主）：是案件成員，寫的是業者組織的案件，走 withCaseMemberTx，與 mandator-contact 相同。
// 動作是 `mandate.terminate`：案件在生效中（`active`）才能終止，業者只有 `admin`，委託人是 `mandator` 關係。
//
// 請求：POST，本文 `{ reason }`，1 到 200 個字（字元）。原因會寫進案件事件而且刪不掉，兩邊的案件頁都看得到。
//   畫面必須在原因欄提示不要填個人資料，文字與規則在 `src/lib/mandate-terminate-rules.ts`（畫面段與伺服器共用）。
// 回應：
//   200 `{ data: { state: 'terminated' } }`。終止立刻生效，沒有終止日。受託人在連結案件的成員有效期關閉，代操作被拒，屋主收到站內通知。
//   400 原因格式有誤。只有通過授權的人看得到，所以不洩漏案件存在。
//   409 `wrong_state`：案件不在生效中（草稿、簽署中，或已經終止、到期）。只有通過授權的人看得到。
//   404：案件不存在、不是委託管理案件、不是成員、承租人、別的屋主、viewer 與 staff，回應逐位元相同。
// 平台只記錄終止，不判斷終止的事由合不合法。

const wrongState = () => jsonError(409, '委託管理案件不在生效中，不能終止', 'wrong_state');

/** 通過身分與角色的檢查，只差案件狀態。這兩個原因在 decideAccess 都排在角色與成員檢查之後。 */
const STATE_DENIALS: readonly string[] = ['state_not_allowed', 'case_closed_read_only'];

/** 已通過授權（或只差案件狀態）的人：先看請求格式，再看狀態。 */
function stateDenialResponse(parsed: ParsedTerminateReason): Response {
  return parsed.ok ? wrongState() : jsonError(400, parsed.message);
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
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

  // 組織脈絡先在自己的組織判斷：受託人的管理員直接寫。委託人（屋主組織的成員）通過但不是主辦組織成員，改走 withCaseMemberTx
  if (rc.kind === 'org') {
    const holder: { member: boolean } = { member: false };
    const first = await inOrgTxAs(async (tx, org) => {
      const check = await checkAccess(tx, 'mandate.terminate', { type: 'case', id: caseId });
      if (!check.allowed) {
        return STATE_DENIALS.includes(check.forbidden.reason) ? stateDenialResponse(parsed) : forbiddenResponse(check.forbidden);
      }
      if (check.grant.via !== 'host_org') {
        holder.member = true;
        return jsonOk({ ok: true });
      }
      if (!parsed.ok) return jsonError(400, parsed.message);
      return terminateResponse(await terminateMandate(tx, caseId, { reason: parsed.reason, actorPartyId: org.partyId, by: 'host_org' }));
    });
    if (!holder.member) return first;
  }

  // 委託人。授權在 withCaseMemberTx 內再做一次，關係與案件狀態都以那一次為準
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'mandate.terminate' }, async (tx: CaseMemberTx) => {
      if (!parsed.ok) return jsonError(400, parsed.message);
      const by: TerminatedBy = 'mandator';
      return terminateResponse(await terminateMandate(tx, tx.caseId, { reason: parsed.reason, actorPartyId: rc.partyId, by }));
    });
  } catch (error) {
    if (error instanceof Forbidden) {
      return STATE_DENIALS.includes(error.reason) ? stateDenialResponse(parsed) : forbiddenResponse(error);
    }
    throw error;
  }
}

function terminateResponse(result: Awaited<ReturnType<typeof terminateMandate>>): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  // not_found：授權通過後不會發生，防禦用，回應與案件不存在相同
  return result.reason === 'wrong_state' ? wrongState() : caseNotFound();
}
