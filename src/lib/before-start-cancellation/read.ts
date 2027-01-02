import { CASE_PARTY_NAME_SQL } from '../case-store/party-name-sql';
import type { OrgTx } from '../pg/with-tx';

// 起租前解除的讀取（#1561）。查詢明確限定目前組織，再加 RLS。呼叫端必須先授權。

/** pending 等同意；agreed 全部同意，案件已結案；declined 承租人不同意；withdrawn 屋主收回；expired 過期；interrupted 自動結束。 */
export type CancellationStatus = 'pending' | 'agreed' | 'declined' | 'withdrawn' | 'expired' | 'interrupted';

/** 自動結束的原因：帳上有變動、送出入住點交、案件離開生效中。 */
export type InterruptedBy = 'receipt' | 'move_in_submitted' | 'case_left_active';

/** 現在不能走起租前解除的原因。條件只寫在資料庫函式 org.before_start_cancellation_blocker（migration 0600）。 */
export type CancellationBlocker = 'not_found' | 'not_applicable' | 'wrong_state' | 'no_term_start' | 'term_started' | 'move_in_submitted' | 'has_receipts';

export interface CancellationConsent {
  partyId: string;
  name: string;
  method: 'paper';
  signedOn: string;
  evidenceName: string;
  recordedAt: string;
}

export interface BeforeStartCancellation {
  id: string;
  reason: string;
  /** 日期都是 YYYY-MM-DD。 */
  sentOn: string;
  /** 最後一天（含）。 */
  expiresOn: string;
  termStart: string;
  /** 過期由讀取當下的日期決定，不等每日排程。 */
  status: CancellationStatus;
  interruptedBy: InterruptedBy | null;
  createdAt: string;
  endedAt: string | null;
  consents: CancellationConsent[];
}

export interface EvidenceRef {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

const IN_ORG = `s.org_id = current_setting('app.org_id', true)`;

export async function cancellationBlocker(tx: OrgTx, caseId: string): Promise<CancellationBlocker | null> {
  const { rows } = await tx.query<{ blocker: CancellationBlocker | null }>('SELECT org.before_start_cancellation_blocker($1) AS blocker', [caseId]);
  return rows[0].blocker;
}

export interface CancellationTenant {
  partyId: string;
  relation: 'lessee' | 'co_lessee';
  name: string;
  email: string;
}

/**
 * 必須同意的每一位：現在的承租人與共同承租人。條件只寫在資料庫函式 org.before_start_cancellation_tenants（migration 0600）。
 * 不用 inspection-records 的 requiredLessees：它用 now() 判斷，等鎖期間才加入的人看不到。
 */
export async function cancellationTenants(tx: OrgTx, caseId: string): Promise<CancellationTenant[]> {
  const { rows } = await tx.query<{ party_id: string; relation: CancellationTenant['relation']; display_name: string; email: string }>(
    `SELECT t.party_id, t.relation, ${CASE_PARTY_NAME_SQL('$1', 't.party_id', { relation: 't.relation', at: 'clock_timestamp()' })} AS display_name, p.email
       FROM org.before_start_cancellation_tenants($1) t JOIN control.parties p ON p.id = t.party_id ORDER BY t.party_id`,
    [caseId],
  );
  return rows.map((r) => ({ partyId: r.party_id, relation: r.relation, name: r.display_name, email: r.email }));
}

/** 這件案件的全部解除，新的在前。 */
export async function listCancellations(tx: OrgTx, caseId: string): Promise<BeforeStartCancellation[]> {
  const { rows } = await tx.query<{
    id: string; reason: string; sent_on: string; expires_on: string; term_start: string; status: CancellationStatus; interrupted_by: InterruptedBy | null; created_at: Date; ended_at: Date | null;
  }>(
    `SELECT s.id, s.reason, to_char(s.sent_on, 'YYYY-MM-DD') AS sent_on, to_char(s.expires_on, 'YYYY-MM-DD') AS expires_on, to_char(s.term_start, 'YYYY-MM-DD') AS term_start,
            CASE WHEN s.status = 'pending' AND org.inspection_today() > s.expires_on THEN 'expired' ELSE s.status END AS status, s.interrupted_by, s.created_at, s.ended_at
       FROM org.before_start_cancellations s WHERE ${IN_ORG} AND s.case_id = $1 ORDER BY s.created_at DESC, s.id DESC`,
    [caseId],
  );
  const consents = await tx.query<{ cancellation_id: string; party_id: string; display_name: string; method: 'paper'; signed_on: string; evidence_name: string; created_at: Date }>(
    `SELECT s.cancellation_id, s.party_id, ${CASE_PARTY_NAME_SQL('s.case_id', 's.party_id', { at: 's.created_at' })} AS display_name, s.method, to_char(s.signed_on, 'YYYY-MM-DD') AS signed_on, s.evidence_name, s.created_at
       FROM org.before_start_cancellation_consents s WHERE ${IN_ORG} AND s.case_id = $1 ORDER BY s.id`,
    [caseId],
  );
  return rows.map((r) => ({
    id: r.id,
    reason: r.reason,
    sentOn: r.sent_on,
    expiresOn: r.expires_on,
    termStart: r.term_start,
    status: r.status,
    interruptedBy: r.interrupted_by,
    createdAt: r.created_at.toISOString(),
    endedAt: r.ended_at?.toISOString() ?? null,
    consents: consents.rows
      .filter((c) => c.cancellation_id === r.id)
      .map((c) => ({ partyId: c.party_id, name: c.display_name, method: c.method, signedOn: c.signed_on, evidenceName: c.evidence_name, recordedAt: c.created_at.toISOString() })),
  }));
}

/** 紙本同意的掃描檔位置。同一份解除的每一位承租人指向同一個檔。沒有時是 null。 */
export async function cancellationEvidenceRef(tx: OrgTx, caseId: string, cancellationId: string): Promise<EvidenceRef | null> {
  const { rows } = await tx.query<{ evidence_key: string; evidence_sha256: string; evidence_name: string; evidence_content_type: string }>(
    `SELECT s.evidence_key, s.evidence_sha256, s.evidence_name, s.evidence_content_type
       FROM org.before_start_cancellation_consents s WHERE ${IN_ORG} AND s.case_id = $1 AND s.cancellation_id = $2 ORDER BY s.id LIMIT 1`,
    [caseId, cancellationId],
  );
  const row = rows[0];
  return row ? { objectKey: row.evidence_key, sha256: row.evidence_sha256, fileName: row.evidence_name, contentType: row.evidence_content_type } : null;
}
