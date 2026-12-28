import { appendAudit } from '../audit';
import { cancelAllPeriods } from '../case-ledger/open';
import { lockCase } from '../case-store/case-lock';
import { dispatch } from '../case-store/dispatch';
import { getOrgName } from '../case-store/repository';
import { BRAND_NAME } from '../brand-name';
import { dbToday } from '../inspection-records/repository';
import { notify, NotifyInputError, type NotifyReceipt } from '../notifications';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { cancellationBlocker, cancellationTenants, listCancellations, type BeforeStartCancellation, type CancellationBlocker, type EvidenceRef } from './read';

// 起租前解除的寫入（#1561，規格 #1554，ADR-0125）。只有屋主自管的租賃案件、紙本同意、帳上沒有錢的情況。
//
// 呼叫端：route，在授權通過之後呼叫，tx 是主辦組織的交易。必須守住的規則在資料庫（migration 0600），這裡先檢查是為了回明確的原因。
//
// 上鎖順序固定：案件（lockCase）→ 押金台帳 → 這一份解除 → 稽核鏈。
// - 登錄入帳先鎖押金台帳，送出入住點交先鎖案件，每日排程、不同意與收回只鎖這一份解除。所以同時發生時一定有一方等，後到的讀到先到的結果。

export type CancellationFailure =
  | { reason: CancellationBlocker | 'already_pending' | 'cancellation_not_found' | 'not_pending' | 'expired' | 'signer_not_tenant' | 'signed_before_sent' | 'signed_in_future' }
  /** 少了哪幾位承租人的簽名。 */
  | { reason: 'signature_missing'; missingPartyIds: string[] };

type Failed = { ok: false; failure: CancellationFailure };
const fail = (failure: CancellationFailure): Failed => ({ ok: false, failure });
const IN_ORG = `org_id = current_setting('app.org_id', true)`;

async function lockForCancellation(tx: OrgTx, caseId: string): Promise<void> {
  await lockCase(tx, caseId);
  await tx.query(`SELECT 1 FROM org.deposit_ledgers WHERE ${IN_ORG} AND case_id = $1 FOR UPDATE`, [caseId]);
}

const viewOf = async (tx: OrgTx, caseId: string, id: string): Promise<BeforeStartCancellation> => (await listCancellations(tx, caseId)).find((c) => c.id === id)!;

/** 現在能不能送出。能是 null。 */
export async function proposeBlocker(tx: OrgTx, caseId: string): Promise<CancellationBlocker | 'already_pending' | null> {
  const blocker = await cancellationBlocker(tx, caseId);
  if (blocker) return blocker;
  return (await listCancellations(tx, caseId)).some((c) => c.status === 'pending') ? 'already_pending' : null;
}

/** 把過期而還沒標記的那一份標成已失效，並寫稽核。today 之後才算過期，預設是資料庫的今天。回傳標了幾份。 */
async function expirePending(tx: OrgTx, caseId: string, today: string): Promise<number> {
  const { rows } = await tx.query<{ id: string }>(
    `UPDATE org.before_start_cancellations SET status = 'expired', ended_at = now() WHERE ${IN_ORG} AND case_id = $1 AND status = 'pending' AND expires_on < $2::date RETURNING id`,
    [caseId, today],
  );
  for (const row of rows) {
    await appendAudit(tx, { action: 'before_start_cancellation.expire', object: { type: 'case', id: caseId }, payload: { caseId, cancellationId: row.id } });
  }
  return rows.length;
}

/** 每日排程用：這一份過期了就標成已失效。today 是排程的日期（台北）。 */
export async function expireCancellation(tx: OrgTx, caseId: string, today: string): Promise<boolean> {
  return (await expirePending(tx, caseId, today)) > 0;
}

export async function proposeCancellation(
  tx: OrgTx,
  input: { caseId: string; reason: string; actorPartyId: string },
): Promise<{ ok: true; cancellation: BeforeStartCancellation } | Failed> {
  await lockForCancellation(tx, input.caseId);
  const blocker = await proposeBlocker(tx, input.caseId);
  if (blocker) return fail({ reason: blocker });
  const today = await dbToday(tx);
  // 上一份過期了、每日排程還沒跑：先標成已失效，唯一索引才放得下新的一份
  await expirePending(tx, input.caseId, today);
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.before_start_cancellations (id, org_id, case_id, reason, sent_on, term_start, proposed_by_party_id)
     SELECT $1, k.org_id, k.id, $3, $4::date, k.term_start, $5 FROM org.cases k WHERE k.${IN_ORG} AND k.id = $2`,
    [id, input.caseId, input.reason, today, input.actorPartyId],
  );
  // 稽核只放編號，不放原因與日期
  await appendAudit(tx, { action: 'before_start_cancellation.propose', object: { type: 'case', id: input.caseId }, payload: { caseId: input.caseId, cancellationId: id } });
  return { ok: true, cancellation: await viewOf(tx, input.caseId, id) };
}

/** 這一份是不是還在等同意。是的話回 null。 */
async function pendingProblem(tx: OrgTx, caseId: string, cancellationId: string): Promise<{ found: BeforeStartCancellation } | { failure: CancellationFailure }> {
  const found = (await listCancellations(tx, caseId)).find((c) => c.id === cancellationId);
  if (!found) return { failure: { reason: 'cancellation_not_found' } };
  if (found.status === 'expired') return { failure: { reason: 'expired' } };
  return found.status === 'pending' ? { found } : { failure: { reason: 'not_pending' } };
}

export interface PaperConsent {
  caseId: string;
  cancellationId: string;
  /** 紙上簽名的承租人與共同承租人。少一位就不能完成。 */
  signerPartyIds: readonly string[];
  /** 最後一位簽名的日期。 */
  signedOn: string;
}

/** 紙本同意能不能完成。只讀不寫：route 寫檔之前呼叫一次，交易內上鎖之後再呼叫一次。 */
export async function checkPaperConsent(tx: OrgTx, input: PaperConsent): Promise<CancellationFailure | null> {
  const pending = await pendingProblem(tx, input.caseId, input.cancellationId);
  if ('failure' in pending) return pending.failure;
  const blocker = await cancellationBlocker(tx, input.caseId);
  if (blocker) return { reason: blocker };
  if (input.signedOn < pending.found.sentOn) return { reason: 'signed_before_sent' };
  if (input.signedOn > (await dbToday(tx))) return { reason: 'signed_in_future' };
  const tenants = (await cancellationTenants(tx, input.caseId)).map((t) => t.partyId);
  if (input.signerPartyIds.some((id) => !tenants.includes(id))) return { reason: 'signer_not_tenant' };
  const missingPartyIds = tenants.filter((id) => !input.signerPartyIds.includes(id));
  return missingPartyIds.length > 0 || tenants.length === 0 ? { reason: 'signature_missing', missingPartyIds } : null;
}

export type PaperConsentResult =
  | { ok: true; cancellation: BeforeStartCancellation; cancelledPeriods: number; notices: NotifyReceipt[]; tenantCount: number }
  | Failed;

const AGREED_TITLE = '租約已在起租前解除';

/** 寫每一位承租人的同意，案件在同一個交易結案，應收全部取消，並通知雙方。不能復原。 */
export async function recordPaperConsent(tx: OrgTx, input: PaperConsent & { evidence: EvidenceRef; actorPartyId: string; now?: Date }): Promise<PaperConsentResult> {
  const { caseId, cancellationId, evidence, actorPartyId } = input;
  await lockForCancellation(tx, caseId);
  await tx.query(`SELECT 1 FROM org.before_start_cancellations WHERE ${IN_ORG} AND case_id = $1 AND id = $2 FOR UPDATE`, [caseId, cancellationId]);
  const failure = await checkPaperConsent(tx, input);
  if (failure) return fail(failure);

  const tenants = await cancellationTenants(tx, caseId);
  for (const tenant of tenants) {
    await tx.query(
      `INSERT INTO org.before_start_cancellation_consents
         (id, org_id, case_id, cancellation_id, party_id, method, signed_on, evidence_key, evidence_sha256, evidence_name, evidence_content_type, recorded_by_party_id)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, 'paper', $5::date, $6, $7, $8, $9, $10)`,
      [newUlid(), caseId, cancellationId, tenant.partyId, input.signedOn, evidence.objectKey, evidence.sha256, evidence.fileName, evidence.contentType, actorPartyId],
    );
  }
  await tx.query(`UPDATE org.before_start_cancellations SET status = 'agreed', ended_at = now(), ended_by_party_id = $3 WHERE ${IN_ORG} AND case_id = $1 AND id = $2`, [caseId, cancellationId, actorPartyId]);
  const closed = await dispatch(tx, caseId, { type: 'cancel_before_start' }, { now: input.now, actor: { partyId: actorPartyId } });
  // 種類與狀態都已在鎖內檢查。拒絕代表程式有誤：丟錯讓整個交易回滾，不留下「已同意但沒結案」
  if (!closed.ok) throw new Error(`案件 ${caseId} 在 ${closed.state} 卻不接受起租前解除`);
  const cancelledPeriods = await cancelAllPeriods(tx, caseId);
  const notices = await notifyAgreed(tx, caseId, tenants.map((t) => t.email));
  await appendAudit(tx, {
    action: 'before_start_cancellation.agree',
    object: { type: 'case', id: caseId },
    payload: { caseId, cancellationId, method: 'paper', consents: tenants.length, notified: notices.length },
  });
  return { ok: true, cancellation: await viewOf(tx, caseId, cancellationId), cancelledPeriods, notices, tenantCount: tenants.length };
}

/** 主辦組織收站內通知，每一位承租人收 Email。內容不放姓名、地址與原因。回傳寫進寄件匣的信。 */
async function notifyAgreed(tx: OrgTx, caseId: string, tenantEmails: readonly string[]): Promise<NotifyReceipt[]> {
  await notify(tx, {
    kind: 'before_start_cancellation.agreed',
    title: AGREED_TITLE,
    body: '承租人已全部同意，案件已結案，應收租金已全部取消。房子可以重新刊登。',
    linkPath: `/cases/${caseId}`,
  });
  const { rows } = await tx.query<{ org_id: string }>(`SELECT current_setting('app.org_id', true) AS org_id`);
  const from = ((await getOrgName(tx, rows[0].org_id)) ?? BRAND_NAME).slice(0, 100);
  const text = [
    '你簽名同意的起租前解除已經完成，這份租約在起租日之前結束。',
    '這份租約的應收租金已經全部取消。',
    '這封信只說明租約已經結束，不影響任一方依契約或法律得主張的權利。',
    '需要雙方簽名的那一份文件時，請向出租人索取。',
  ].join('\n');
  const sent: NotifyReceipt[] = [];
  for (const to of tenantEmails) {
    try {
      sent.push(await notify(tx, { kind: 'before_start_cancellation.agreed', title: AGREED_TITLE, body: text, inApp: false, email: { to, from, caseId } }));
    } catch (error) {
      // 一位承租人的 Email 不合格，不讓解除回滾：每一位都已簽名。回應寫出通知了幾位
      if (!(error instanceof NotifyInputError)) throw error;
    }
  }
  return sent;
}

/** 承租人不同意（由屋主登記），或屋主收回。契約不變。 */
export async function endCancellation(
  tx: OrgTx,
  input: { caseId: string; cancellationId: string; status: 'declined' | 'withdrawn'; actorPartyId: string },
): Promise<{ ok: true; cancellation: BeforeStartCancellation } | Failed> {
  await tx.query(`SELECT 1 FROM org.before_start_cancellations WHERE ${IN_ORG} AND case_id = $1 AND id = $2 FOR UPDATE`, [input.caseId, input.cancellationId]);
  const pending = await pendingProblem(tx, input.caseId, input.cancellationId);
  if ('failure' in pending) return fail(pending.failure);
  await tx.query(`UPDATE org.before_start_cancellations SET status = $3, ended_at = now(), ended_by_party_id = $4 WHERE ${IN_ORG} AND case_id = $1 AND id = $2`, [
    input.caseId, input.cancellationId, input.status, input.actorPartyId,
  ]);
  await appendAudit(tx, {
    action: input.status === 'declined' ? 'before_start_cancellation.decline' : 'before_start_cancellation.withdraw',
    object: { type: 'case', id: input.caseId },
    payload: { caseId: input.caseId, cancellationId: input.cancellationId },
  });
  return { ok: true, cancellation: await viewOf(tx, input.caseId, input.cancellationId) };
}
