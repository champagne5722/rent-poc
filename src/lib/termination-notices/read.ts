import type { OrgTx } from '../pg/with-tx';
import type { NoticeGiver, NoticeMethod, TerminationBasis, TerminationCause } from './rules';

// 終止通知的讀取（#1603）。查詢明確限定目前組織，再加 RLS。呼叫端必須先授權。
// 這個檔不引用點交與案件帳務的模組：發起退租（inspection-records/move-out.ts）與終止日（case-ledger/terminate.ts）都讀它。

export interface TerminationNotice {
  id: string;
  /** 被這一筆更正的通知。第一次的通知是 null。 */
  correctsNoticeId: string | null;
  correctionReason: string | null;
  givenBy: NoticeGiver;
  basis: TerminationBasis;
  cause: TerminationCause | null;
  /** 日期都是 YYYY-MM-DD。 */
  noticedOn: string;
  servedOn: string;
  method: NoticeMethod;
  terminationDate: string;
  demandNoticedOn: string | null;
  demandDeadlineOn: string | null;
  reason: string;
  evidenceName: string;
  recordedByPartyId: string;
  /** 記錄的時間，ISO 8601。 */
  recordedAt: string;
}

export interface EvidenceRef {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

interface Row {
  id: string;
  corrects_notice_id: string | null;
  correction_reason: string | null;
  given_by: NoticeGiver;
  basis: TerminationBasis;
  cause: TerminationCause | null;
  noticed_on: string;
  served_on: string;
  method: NoticeMethod;
  termination_date: string;
  demand_noticed_on: string | null;
  demand_deadline_on: string | null;
  reason: string;
  evidence_name: string;
  recorded_by_party_id: string;
  created_at: Date;
}

const day = (column: string) => `to_char(n.${column}, 'YYYY-MM-DD') AS ${column}`;
const COLUMNS = `n.id, n.corrects_notice_id, n.correction_reason, n.given_by, n.basis, n.cause, ${day('noticed_on')}, ${day('served_on')}, n.method,
  ${day('termination_date')}, ${day('demand_noticed_on')}, ${day('demand_deadline_on')}, n.reason, n.evidence_name, n.recorded_by_party_id, n.created_at`;
const IN_ORG = `n.org_id = current_setting('app.org_id', true)`;
const NOT_CORRECTED = `NOT EXISTS (SELECT 1 FROM org.termination_notices c WHERE c.org_id = n.org_id AND c.corrects_notice_id = n.id)`;

const toNotice = (row: Row): TerminationNotice => ({
  id: row.id,
  correctsNoticeId: row.corrects_notice_id,
  correctionReason: row.correction_reason,
  givenBy: row.given_by,
  basis: row.basis,
  cause: row.cause,
  noticedOn: row.noticed_on,
  servedOn: row.served_on,
  method: row.method,
  terminationDate: row.termination_date,
  demandNoticedOn: row.demand_noticed_on,
  demandDeadlineOn: row.demand_deadline_on,
  reason: row.reason,
  evidenceName: row.evidence_name,
  recordedByPartyId: row.recorded_by_party_id,
  recordedAt: row.created_at.toISOString(),
});

/** 有效的終止通知：沒有被更正的那一筆。沒有通知時是 null。 */
export async function effectiveNoticeOf(tx: OrgTx, caseId: string): Promise<TerminationNotice | null> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.termination_notices n WHERE ${IN_ORG} AND n.case_id = $1 AND ${NOT_CORRECTED}`, [caseId]);
  return rows[0] ? toNotice(rows[0]) : null;
}

/** 這件案件的全部通知，含被更正的，新的在前。 */
export async function listNotices(tx: OrgTx, caseId: string): Promise<TerminationNotice[]> {
  const { rows } = await tx.query<Row>(`SELECT ${COLUMNS} FROM org.termination_notices n WHERE ${IN_ORG} AND n.case_id = $1 ORDER BY n.created_at DESC, n.id DESC`, [caseId]);
  return rows.map(toNotice);
}

/** 一筆通知的證明檔位置。recordedBy 有值時只找這個人記的那一筆。找不到是 null。 */
export async function noticeEvidenceRef(tx: OrgTx, caseId: string, noticeId: string, recordedBy: string | null = null): Promise<EvidenceRef | null> {
  const { rows } = await tx.query<{ evidence_key: string; evidence_sha256: string; evidence_name: string; evidence_content_type: string }>(
    `SELECT n.evidence_key, n.evidence_sha256, n.evidence_name, n.evidence_content_type
       FROM org.termination_notices n WHERE ${IN_ORG} AND n.case_id = $1 AND n.id = $2 AND ($3::text IS NULL OR n.recorded_by_party_id = $3)`,
    [caseId, noticeId, recordedBy],
  );
  const row = rows[0];
  return row ? { objectKey: row.evidence_key, sha256: row.evidence_sha256, fileName: row.evidence_name, contentType: row.evidence_content_type } : null;
}
