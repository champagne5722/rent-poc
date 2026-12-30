import { openCaseLedger, type LeaseTerms, type OpenCaseLedgerResult } from '../case-ledger';
import { newUlid } from './ulid';
import type { OrgTx } from './with-tx';

// 測試用：給案件一份雙方已簽完的合約，連同簽署任務與簽署人（#1721 的入帳日下限要看簽約日）。
// 直接寫表，不走送簽流程；走正式入口的測試在 src/app/api/contracts/contracts.receipt-date.route.test.ts。
//
// 測試要替案件開帳並登錄入帳時，用 openSignedCaseLedger 取代 openCaseLedger。只開帳、沒有簽約紀錄的案件，
// 正式流程不會有，登錄入帳會被 signing_date_missing 擋下，測不到原本要測的事。

export interface SignedSeat {
  role: 'party_a' | 'party_b' | 'practitioner';
  /** 簽完的時間。沒有給時是現在；網站的身分只能寫簽署任務建立之後的時間，過去的時間要用種子的身分。null 是還沒簽。 */
  signedAt?: Date | null;
  concurrentRoles?: string[];
}

export type SignCaseOptions =
  /**
   * 線上簽署。沒有給席位時是出租人與承租人各一位，現在簽完，每位都有自己的「已簽」事件。
   * events: false 是修正前只收到「全部完成」的舊資料：簽署時間有值，沒有個別事件（#1793）。
   */
  | { method?: 'online'; provider?: 'mock' | 'dottedsign'; seats?: SignedSeat[]; events?: boolean; createdAt?: Date; kind?: 'lease' | 'master_lease' | 'sublease' }
  /** 紙本簽署。signedOn 是業者登記的簽署日，partyId 是上傳的人。 */
  | { method: 'paper'; signedOn: string; partyId: string; kind?: 'lease' | 'master_lease' | 'sublease' };

/** 簽好合約再開帳（押金台帳與應收期別），和正式流程的結果相同。signing 不傳時雙方現在在線上簽完；null 是沒有合約，只開帳。回傳 openCaseLedger 的結果。 */
export async function openSignedCaseLedger(tx: OrgTx, caseId: string, terms: LeaseTerms, signing?: SignCaseOptions | null): Promise<OpenCaseLedgerResult> {
  if (signing !== null) await signCaseContract(tx, caseId, signing);
  return openCaseLedger(tx, caseId, terms);
}

/** 替案件建一份已簽完的合約，掛成案件目前的合約；案件已經有合約時，把那一份簽完。回傳合約編號。 */
export async function signCaseContract(tx: OrgTx, caseId: string, options: SignCaseOptions = {}): Promise<string> {
  const taskId = newUlid();
  const current = await tx.query<{ id: string }>(`SELECT subject_id AS id FROM org.case_documents WHERE case_id = $1 AND subject_type = 'contract'`, [caseId]);
  const existing = current.rows[0]?.id;
  const contractId = existing ?? newUlid();
  const kind = options.kind ?? 'lease';
  const paper = options.method === 'paper' ? options : null;
  const provider = options.method === 'paper' ? 'paper' : (options.provider ?? 'mock');
  const at = options.method === 'paper' ? null : (options.createdAt ?? null);
  const withEvents = options.method !== 'paper' && options.events !== false;
  const seats: SignedSeat[] = options.method === 'paper' ? [{ role: 'party_a' }, { role: 'party_b' }] : (options.seats ?? [{ role: 'party_a' }, { role: 'party_b' }]);

  if (!existing) {
    await tx.query(
      `INSERT INTO org.contracts (id, org_id, case_id, contract_type, status, signing_method, created_at)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, 'completed', $4, coalesce($5::timestamptz, now()))`,
      [contractId, caseId, kind, paper ? 'paper' : 'online', at],
    );
    await tx.query(
      `INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id)
       VALUES (current_setting('app.org_id', true), $1, $2, 'contract', $3)`,
      [caseId, `${kind}.contract`, contractId],
    );
  }
  await tx.query(
    `INSERT INTO org.sign_tasks (id, org_id, provider, provider_task_ref, subject_type, subject_id, status, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $1, 'contract', $3, 'in_progress', coalesce($4::timestamptz, now()))`,
    [taskId, provider, contractId, at],
  );
  for (const [position, seat] of seats.entries()) {
    await tx.query(
      `INSERT INTO org.signers (id, org_id, sign_task_id, position, role, name, email, status, signed_at, concurrent_roles)
       VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, '簽署人', $5, $6, CASE WHEN $6 = 'signed' THEN coalesce($7::timestamptz, now()) END, $8::jsonb)`,
      [newUlid(), taskId, position, seat.role, `signer${position}@example.com`, seat.signedAt === null ? 'pending' : 'signed', seat.signedAt ?? null, seat.concurrentRoles ? JSON.stringify(seat.concurrentRoles) : null],
    );
    if (withEvents && seat.signedAt !== null) await insertSignedEvent(tx, { provider, taskRef: taskId, email: `signer${position}@example.com`, at: seat.signedAt ?? null });
  }
  if (paper) await registerPaperSigning(tx, taskId, paper.signedOn, paper.partyId);
  await tx.query(`UPDATE org.sign_tasks SET status = 'completed' WHERE id = $1`, [taskId]);
  if (existing) await tx.query(`UPDATE org.contracts SET status = 'completed', signing_method = $2 WHERE id = $1`, [contractId, paper ? 'paper' : 'online']);
  return contractId;
}

/** 一則已處理的「已簽」事件，和正式流程一樣留在 inbox。at 是 null 時和簽署時間一樣用交易的現在。 */
export async function insertSignedEvent(tx: OrgTx, event: { provider: string; taskRef: string; email: string; at: Date | null }): Promise<void> {
  const id = newUlid();
  await tx.query(`SELECT control.inbox_insert($1, $2, encode(sha256(convert_to($1, 'UTF8')), 'hex'), $3, 'signed', $4, NULL, coalesce($5::timestamptz, now()))`, [id, event.provider, event.taskRef, event.email, event.at]);
  for (const status of ['processing', 'done']) await tx.query('SELECT control.inbox_transition($1, $2)', [id, status]);
}

/** 紙本簽署登記。上傳者必須是目前請求的使用者，所以先換成 partyId，寫完換回來。 */
async function registerPaperSigning(tx: OrgTx, taskId: string, signedOn: string, partyId: string): Promise<void> {
  const id = newUlid();
  const { rows } = await tx.query<{ previous: string | null }>(`SELECT current_setting('app.party_id', true) AS previous`);
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [partyId]);
  await tx.query(
    `INSERT INTO org.paper_signings (id, org_id, sign_task_id, signed_on, declared_scan_complete, declared_counterparty_informed, declared_authorized, declaration_version, host_role, scan_key, scan_sha256, scan_byte_size, uploaded_by)
     VALUES ($1, current_setting('app.org_id', true), $2, $3::date, true, true, true, 'paper-declaration-v1', 'party_a', 'org/' || current_setting('app.org_id', true) || '/paper-scans/' || $1 || '/scan.pdf', repeat('a', 64), 10, $4)`,
    [id, taskId, signedOn, partyId],
  );
  await tx.query(`SELECT set_config('app.party_id', $1, true)`, [rows[0].previous ?? '']);
}
