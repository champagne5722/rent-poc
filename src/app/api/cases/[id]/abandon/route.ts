import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess } from '@/lib/authorize';
import { abandonCase, getCase, type AbandonCaseResult } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { lockCase } from '@/lib/case-store/case-lock';
import { renewalSourceOf } from '@/lib/case-store/renewal';
import { ABANDON_WHILE_SENDING_MESSAGE, sendingResponseOf } from '@/lib/contract-sending';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { withTx } from '@/lib/pg/database';
import { Unauthenticated, toDbContext } from '@/lib/request-context';
import { advanceAfterTerminationNotice } from '@/lib/termination-notices/advance';

// 放棄案件（MIL-253，事實檔 2.2、G3，#855）。案件轉成已放棄（`aborted`），沿用既有的 `abandon` 轉移。
// 動作是 `case.abandon`：主辦組織的 admin、staff，案件在草稿或簽署中。沒有案件關係的路徑，所以不經 `withCaseMemberTx`：
// 屋主、承租人、別的組織、viewer、營運者與只有個人身分的人，回應都與案件不存在逐位元相同。
// 委託已無效的代管租賃案件也能放棄（動作在 MANDATE_FREEZE_EXEMPT_ACTIONS）。
// 案件下的合約與文件不刪除，也不改狀態。還有文件在簽署中時必須先撤回。
//
// 請求：POST。本文是選填的 JSON `{ reason, contract_ended_by_agreement }`。契約已簽完、另一份必要文件被拒簽或撤回時，兩項都必填。
// 回應：
//   200 `{ data: { state: 'aborted' } }`。案件事件是 `aborted`，同交易寫 `case.abandon` 稽核。
//   409 `wrong_state`：案件已生效或已結束。
//   409 `document_in_signing`：還有文件在簽署中，包括不是案件目前那一份的合約（#1664）與附件二（#1667）。
//   409 `contract_sending`：案件的合約正在送簽，資料庫擋下（migration 0527，#1664）。超過 10 分鐘沒有結果時不再擋。
//   409 `disclosure_sending`：不動產說明書正在送簽，資料庫擋下（migration 0526，#1654）。超過 10 分鐘沒有結果時不再擋。
//   409 `sublease_consent_sending`：附件二正在送簽，資料庫擋下（migration 0528，#1667）。超過 10 分鐘沒有結果時不再擋。
//   409 `completed_contract_needs_agreement`：契約已簽完，缺雙方同意終止的確認或原因。
//   404：案件不存在、格式錯誤、不是主辦組織的 admin 或 staff，回應逐位元相同。
//   409 只有通過身分與角色檢查的主辦組織成員看得到，所以不洩漏案件存在。

const wrongState = () => jsonError(409, '只有草稿或簽署中的案件能放棄', 'wrong_state');

function abandonResponse(result: AbandonCaseResult): Response {
  if (result.ok) return jsonOk({ data: { state: result.state } });
  switch (result.reason) {
    case 'wrong_state':
      return wrongState();
    case 'document_in_signing':
      return jsonError(409, '還有文件在簽署中，請先撤回送簽，再放棄案件', result.reason);
    case 'completed_contract_needs_agreement':
      return jsonError(409, '契約已由雙方簽署完成。請先和對方談妥終止這份契約，再確認並填寫原因', result.reason);
    case 'not_found':
      // 授權通過後不會發生，防禦用，回應與案件不存在相同
      return caseNotFound();
  }
}

/** 只因案件狀態被拒絕的原因碼：身分與角色都通過（檢查順序見 src/lib/access/README.md）。 */
const STATE_DENIALS: readonly string[] = ['state_not_allowed', 'case_closed_read_only'];

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const body = ((await readJson(request)) ?? {}) as { reason?: unknown; contract_ended_by_agreement?: unknown };
  const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 200) : null;

  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 沒有組織身分的人（承租人、屋主的個人身分、營運者）不可能是主辦組織的成員，與案件不存在相同
  if (rc.kind !== 'org') return caseNotFound();

  try {
    return await withTx(toDbContext(rc), async (tx) => {
      bindAccessContext(tx, rc);
      const check = await checkAccess(tx, 'case.abandon', { type: 'case', id: caseId }, { forWrite: true });
      if (!check.allowed) {
        if (!STATE_DENIALS.includes(check.forbidden.reason)) return caseNotFound();
        // 已通過身分與角色檢查的主辦組織成員，讀案件狀態算出說明文字
        const record = await getCase(tx, caseId);
        return record ? wrongState() : caseNotFound();
      }
      // 放棄的是續約案件時，來源案件可能已有終止通知在等這份續約處理完（#1603）。
      // 先鎖來源案件再寫稽核，順序和建立續約、登記終止通知相同，兩個交易才不會互等
      const source = await renewalSourceOf(tx, caseId);
      if (source) await lockCase(tx, source.sourceCaseId);
      const result = await abandonCase(tx, caseId, { actorPartyId: rc.partyId, reason, contractEndedByAgreement: body.contract_ended_by_agreement === true });
      if (result.ok && source) await advanceAfterTerminationNotice(tx, { caseId: source.sourceCaseId, actorPartyId: rc.partyId });
      return abandonResponse(result);
    });
  } catch (error) {
    const sending = sendingResponseOf(error, ABANDON_WHILE_SENDING_MESSAGE);
    if (sending) return sending;
    throw error;
  }
}
