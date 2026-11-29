import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess } from '@/lib/authorize';
import { abandonCase, getCase, type AbandonCaseResult } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { Unauthenticated, toDbContext } from '@/lib/request-context';

// 放棄草稿案件（MIL-253，事實檔 2.2、G3）。草稿的案件轉成已中止（`aborted`），沿用既有的 `abandon` 轉移。
// 動作是 `case.abandon`：主辦組織的 admin、staff，案件在草稿。沒有案件關係的路徑，所以不經 `withCaseMemberTx`：
// 屋主、承租人、別的組織、viewer、營運者與只有個人身分的人，回應都與案件不存在逐位元相同。
// 委託已無效的代管租賃案件也能放棄（動作在 MANDATE_FREEZE_EXEMPT_ACTIONS）。
// 案件下的合約不刪除。簽署中的案件必須先撤回送簽（POST /api/contracts/[id]/void），案件回到草稿後才能放棄。
//
// 請求：POST，不需要本文。本文會被忽略。放棄不收原因。
// 回應：
//   200 `{ data: { state: 'aborted' } }`。案件事件是 `aborted`，同交易寫 `case.abandon` 稽核。
//   409 `wrong_state`：案件不在草稿。簽署中的說明要先撤回送簽，其他狀態說明只有草稿能放棄。
//   404：案件不存在、格式錯誤、不是主辦組織的 admin 或 staff，回應逐位元相同。
//   409 只有通過身分與角色檢查的主辦組織成員看得到，所以不洩漏案件存在。

const wrongState = (state: string) =>
  jsonError(
    409,
    state === 'signing' ? '簽署中的案件必須先撤回送簽，回到草稿後才能放棄' : '只有草稿的案件能放棄',
    'wrong_state',
  );

function abandonResponse(result: AbandonCaseResult): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  switch (result.reason) {
    case 'wrong_state':
      return wrongState(result.state);
    case 'not_found':
      // 授權通過後不會發生，防禦用，回應與案件不存在相同
      return caseNotFound();
  }
}

/** 只因案件狀態被拒絕的原因碼：身分與角色都通過，案件狀態與終態唯讀排在最後檢查。 */
const STATE_DENIALS: readonly string[] = ['state_not_allowed', 'case_closed_read_only'];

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
  // 沒有組織身分的人（承租人、屋主的個人身分、營運者）不可能是主辦組織的成員，與案件不存在相同
  if (rc.kind !== 'org') return caseNotFound();

  return withTx(toDbContext(rc), async (tx) => {
    bindAccessContext(tx, rc);
    const check = await checkAccess(tx, 'case.abandon', { type: 'case', id: caseId });
    if (!check.allowed) {
      if (!STATE_DENIALS.includes(check.forbidden.reason)) return caseNotFound();
      // 已通過身分與角色檢查的主辦組織成員，讀案件狀態算出說明文字
      const record = await getCase(tx, caseId);
      return record ? wrongState(record.state) : caseNotFound();
    }
    return abandonResponse(await abandonCase(tx, caseId, { actorPartyId: rc.partyId }));
  });
}
