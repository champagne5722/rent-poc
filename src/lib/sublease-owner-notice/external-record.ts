import { recordLessorNotified } from './event';
import { appendAudit } from '../audit';
import { getCase } from '../case-store/repository';
import { getContract } from '../contracts';
import { getFileStore, parseObjectKey, sha256Hex } from '../file-store';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { ExternalNoticeFailure, ExternalNoticeRecord, NoticeMethod, RecordExternalNoticeInput, RecordExternalNoticeResult } from './external-record-types';

// 記錄系統外的書面通知（MIL-259，條例第 29 條第 3 項）。
// 通知屋主的節點有兩種完成方式：系統寄 email（queue.ts），與業者在系統外書面通知屋主，再回平台記錄（這個檔）。
// 兩種方式寫在同一張表 org.sublease_owner_notices，來源不同（origin = 'external_record'）。不另做一套通知的流程。
//
// 平台只記錄業者說的事實，不判斷通知是否送達。記錄只增不改，一份轉租合約最多一筆。
// 記錄之後，這份轉租合約的 20 日與 30 日提醒停止（sublease-owner-notice-reminders.ts 的 NOT EXISTS）。
//
// 呼叫端必須先 authorize('sublease_owner_notice.record', ...)，而且是主辦組織的路徑。這個函式不檢查權限，只檢查案件的事實。
// 資料庫的觸發器 org.sublease_owner_notices_before_insert 再檢查一次（案件、合約、日期、記錄人）。
// 稽核事件不放備註、檔名與憑證的 key。

const IN_ORG = `current_setting('app.org_id', true)`;

interface RecordRow {
  id: string;
  notified_on: string;
  notice_method: NoticeMethod;
  note: string | null;
  evidence_name: string | null;
  created_at: Date;
}

const RECORD_COLUMNS = `id, to_char(notified_on, 'YYYY-MM-DD') AS notified_on, notice_method, note, evidence_name, created_at`;

function toRecord(row: RecordRow): ExternalNoticeRecord {
  return {
    id: row.id,
    notifiedOn: row.notified_on,
    method: row.notice_method,
    note: row.note,
    hasEvidence: row.evidence_name !== null,
    evidenceName: row.evidence_name,
    recordedAt: row.created_at.toISOString(),
  };
}

/** 資料庫的台北日期，與觸發器用同一個來源。 */
async function todayInTaipeiFromDb(tx: OrgTx): Promise<string> {
  const { rows } = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d`);
  return rows[0].d;
}

/**
 * 現在能不能記錄：回擋下的原因，能記錄回 null。只讀不寫。
 * 案件必須是轉租案件，目前的合約必須是已簽完的轉租合約（簽完之前沒有簽約這件事，也就沒有通知的義務）。
 */
export async function externalNoticeBlocker(tx: OrgTx, caseId: string, options: { notifiedOn?: string } = {}): Promise<ExternalNoticeFailure | null> {
  const record = await getCase(tx, caseId);
  if (!record) return { reason: 'case_not_found' };
  if (record.caseKind !== 'sublease' || record.currentContractId === null) return { reason: 'not_applicable' };
  const contract = await getContract(tx, record.currentContractId);
  if (!contract || contract.contract_type !== 'sublease' || contract.status !== 'completed') return { reason: 'not_applicable' };

  const { rows: recorded } = await tx.query(
    `SELECT 1 FROM org.sublease_owner_notices WHERE contract_id = $1 AND origin = 'external_record' AND org_id = ${IN_ORG}`,
    [contract.id],
  );
  if (recorded.length > 0) return { reason: 'already_recorded' };

  if (options.notifiedOn !== undefined && options.notifiedOn > (await todayInTaipeiFromDb(tx))) return { reason: 'notified_on_in_future' };
  return null;
}

export async function recordExternalNotice(tx: OrgTx, input: RecordExternalNoticeInput): Promise<RecordExternalNoticeResult> {
  // 鎖住案件列。同一個案件的兩個併發請求依序進來，第二個讀到已經記錄，回 already_recorded
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = ${IN_ORG} FOR UPDATE`, [input.caseId]);
  const blocker = await externalNoticeBlocker(tx, input.caseId, { notifiedOn: input.notifiedOn });
  if (blocker) return { ok: false, failure: blocker };

  const record = await getCase(tx, input.caseId);
  // blocker 已確認案件與目前的合約存在。拿不到代表程式有誤
  if (!record || record.currentContractId === null) throw new Error(`案件 ${input.caseId} 在檢查之後消失`);

  const evidence = input.evidence;
  const { rows } = await tx.query<RecordRow>(
    `INSERT INTO org.sublease_owner_notices
       (id, org_id, case_id, master_case_id, contract_id, origin, requested_by_party_id,
        notified_on, notice_method, note, evidence_key, evidence_sha256, evidence_name, evidence_content_type)
     VALUES ($1, ${IN_ORG}, $2, $3, $4, 'external_record', $5, $6, $7, $8, $9, $10, $11, $12)
     RETURNING ${RECORD_COLUMNS}`,
    [
      newUlid(),
      input.caseId,
      record.linkedMasterLeaseCaseId,
      record.currentContractId,
      input.actorPartyId,
      input.notifiedOn,
      input.method,
      input.note,
      evidence?.objectKey ?? null,
      evidence?.sha256 ?? null,
      evidence?.fileName ?? null,
      evidence?.contentType ?? null,
    ],
  );
  await appendAudit(tx, {
    action: 'sublease_owner_notice.record_external',
    object: { type: 'case', id: input.caseId },
    payload: { notice_id: rows[0].id, contract_id: record.currentContractId, method: input.method, has_evidence: evidence !== null },
  });
  await recordLessorNotified(tx, input.caseId, 'paper', { actorPartyId: input.actorPartyId });
  return { ok: true, record: toRecord(rows[0]) };
}

/** 這個案件目前的紀錄。還沒有回 null。只給主辦組織的 route 用。 */
export async function getExternalNoticeRecord(tx: OrgTx, caseId: string): Promise<ExternalNoticeRecord | null> {
  const { rows } = await tx.query<RecordRow>(
    `SELECT ${RECORD_COLUMNS} FROM org.sublease_owner_notices
      WHERE case_id = $1 AND origin = 'external_record' AND org_id = ${IN_ORG}
      ORDER BY id DESC LIMIT 1`,
    [caseId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export interface NoticeEvidenceRef {
  noticeId: string;
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

/** 憑證的位置與雜湊。沒有記錄或沒有憑證回 null。 */
export async function getNoticeEvidenceRef(tx: OrgTx, caseId: string): Promise<NoticeEvidenceRef | null> {
  const { rows } = await tx.query<{ id: string; evidence_key: string | null; evidence_sha256: string | null; evidence_name: string | null; evidence_content_type: string | null }>(
    `SELECT id, evidence_key, evidence_sha256, evidence_name, evidence_content_type FROM org.sublease_owner_notices
      WHERE case_id = $1 AND origin = 'external_record' AND org_id = ${IN_ORG}
      ORDER BY id DESC LIMIT 1`,
    [caseId],
  );
  const row = rows[0];
  if (!row || row.evidence_key === null || row.evidence_sha256 === null || row.evidence_name === null || row.evidence_content_type === null) return null;
  return { noticeId: row.id, objectKey: row.evidence_key, sha256: row.evidence_sha256, fileName: row.evidence_name, contentType: row.evidence_content_type };
}

export type OpenEvidenceResult = { status: 'ok'; bytes: Uint8Array } | { status: 'file_missing' } | { status: 'file_corrupted' };

/** 讀憑證並核對 SHA-256。在交易外呼叫（交易內不得有檔案 I/O，ADR-0012 決議 10）。 */
export async function openNoticeEvidence(ref: NoticeEvidenceRef): Promise<OpenEvidenceResult> {
  const bytes = await getFileStore('general').read(parseObjectKey(ref.objectKey));
  if (!bytes) return { status: 'file_missing' };
  if (sha256Hex(bytes) !== ref.sha256) return { status: 'file_corrupted' };
  return { status: 'ok', bytes };
}

/**
 * 屋主讀「業者已記錄書面通知」的通知日期（只有日期）。呼叫端必須在 `withCaseMemberTx` 內，
 * 而且 `tx.relations` 含 `owner`。這是屋主唯一的讀取路徑：備註、通知方式與憑證不給屋主。
 * 查詢固定用 tx.caseId，不接受別的案件。沒有記錄回 null。
 */
export async function getRecordedNoticeDateForOwner(tx: OrgTx & { caseId: string; relations: readonly string[] }): Promise<string | null> {
  if (!tx.relations.includes('owner')) return null;
  const { rows } = await tx.query<{ notified_on: string }>(
    `SELECT to_char(notified_on, 'YYYY-MM-DD') AS notified_on FROM org.sublease_owner_notices
      WHERE case_id = $1 AND origin = 'external_record' AND org_id = ${IN_ORG}
      ORDER BY id DESC LIMIT 1`,
    [tx.caseId],
  );
  return rows[0]?.notified_on ?? null;
}
