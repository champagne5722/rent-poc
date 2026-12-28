import type { ActionId } from '../access';
import { writeAsHostOrMember } from '../case-store';
import { caseIdOf, caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { withTx } from '../pg/database';
import { jsonError, jsonOk } from '../http';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { Unauthenticated, type RequestContext } from '../request-context';
import { undeliveredTenants, type UndeliveredTenant } from './notices';
import type { CancellationFailure } from './record';

// 起租前解除 route 共用的骨架（#1561）。只有主辦組織能讀與寫：動作表沒有給任何案件關係，
// 所以承租人、別的組織、沒有權限的角色與案件不存在，回應都相同（404）。

export interface CancellationCtx {
  params: Promise<{ id: string; cancellationId: string }>;
}

/** 路徑上的案件與解除的編號。格式不對是 null，呼叫端回 caseNotFound()。 */
export async function cancellationIdsOf(params: CancellationCtx['params']): Promise<{ caseId: string; cancellationId: string } | null> {
  const caseId = await caseIdOf(params);
  const { cancellationId } = await params;
  return caseId && isUlid(cancellationId) ? { caseId, cancellationId } : null;
}

const MESSAGES: Readonly<Record<Exclude<CancellationFailure['reason'], 'not_found'>, readonly [number, string]>> = {
  not_applicable: [409, '目前只有屋主自管的租賃案件能用起租前解除'],
  wrong_state: [409, '案件必須在生效中，才能用起租前解除'],
  no_term_start: [409, '這件案件沒有租期起日，不能用起租前解除。請改走退租'],
  term_started: [409, '已經到了起租日，不能用起租前解除。請改走退租'],
  move_in_submitted: [409, '入住點交已經送出，不能用起租前解除。請改走退租'],
  has_receipts: [409, '這件案件已經有入帳，目前還不能用起租前解除。仍要結束租約時，請改走退租'],
  already_pending: [409, '已經有一份在等承租人同意。要改內容時，請先收回再重新送出'],
  cancellation_not_found: [404, '這一份起租前解除不存在'],
  not_pending: [409, '這一份起租前解除已經結束。請重新整理後再操作'],
  expired: [409, '這一份起租前解除已經過期，租約照舊有效。仍要解除時請重新送出'],
  signer_not_tenant: [422, '簽名的人必須是這件案件現在的承租人或共同承租人'],
  signed_before_sent: [422, '簽名日不得早於送出日。請用這一份送出之後雙方簽名的文件'],
  signed_in_future: [422, '簽名日不得晚於今天'],
  signature_missing: [422, '每一位承租人與共同承租人都必須簽名，少一位就不能解除'],
};

export function cancellationFailureResponse(failure: CancellationFailure): Response {
  if (failure.reason === 'not_found') return caseNotFound();
  const [status, message] = MESSAGES[failure.reason];
  if (failure.reason === 'signature_missing') return jsonOk({ error: message, code: failure.reason, missingPartyIds: failure.missingPartyIds }, { status });
  return jsonError(status, message, failure.reason);
}

export type OrgContext = Extract<RequestContext, { kind: 'org' }>;
const MANAGE: ActionId = 'before_start_cancellation.manage';

/** 目前的身分。沒有登入回 401；不是組織身分回案件不存在。 */
export async function orgContext(): Promise<OrgContext | Response> {
  try {
    const rc = await requestContext();
    return rc.kind === 'org' ? rc : caseNotFound();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
}

/** 授權後在主辦組織的交易內執行。沒有權限時回 404 的回應；案件不在生效中時是 wrong_state。 */
export async function manageAsHost<R extends object>(rc: OrgContext, caseId: string, run: (tx: OrgTx) => Promise<R>): Promise<R | { ok: false; failure: CancellationFailure } | Response> {
  const outcome = await writeAsHostOrMember<R | { ok: false; failure: CancellationFailure }>(rc, {
    action: MANAGE,
    caseId,
    host: run,
    // 動作表沒有給任何案件關係，所以走不到。走到代表動作表改了而這裡沒有跟著改
    member: async () => {
      throw new Error(`${MANAGE} 沒有案件成員的路徑`);
    },
    stateBlocked: async () => ({ ok: false, failure: { reason: 'wrong_state' } }),
  });
  return outcome.kind === 'denied' ? caseNotFound() : outcome.value;
}

/**
 * 派送之後，哪幾位承租人沒有收到。寫入已經提交，所以讀取失敗時不回錯誤，只記 log 並回 null（不知道）：
 * 回錯誤會讓屋主以為沒有做成。之後從 GET 與我的待辦看得到。
 */
export async function undeliveredAfterSend(rc: OrgContext, cancellation: { id: string; status: string }, caseId: string): Promise<UndeliveredTenant[] | null> {
  try {
    return await withTx({ kind: 'org', orgId: rc.orgId, partyId: rc.partyId }, (tx) => undeliveredTenants(tx, { id: cancellation.id, caseId, status: cancellation.status }));
  } catch (error) {
    console.error('[before-start-cancellation] 讀取通知結果失敗', error);
    return null;
  }
}
