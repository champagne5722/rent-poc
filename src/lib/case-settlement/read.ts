import { getFileStore, parseObjectKey, sha256Hex } from '../file-store';
import type { OrgTx } from '../pg/with-tx';
import type { SettlementMethod, SettlementRecord } from './types';

// 系統外結算紀錄的讀取（MIL-243）。查詢明確限定目前組織，再加 RLS。呼叫端必須先 authorize('case.read_settlement', ...)。

export interface SettlementRow {
  id: string;
  case_id: string;
  method: SettlementMethod;
  settled_on: string;
  note: string;
  evidence_name: string | null;
  evidence_content_type: string | null;
  created_at: Date;
}

export const SETTLEMENT_COLUMNS = `id, case_id, method, to_char(settled_on, 'YYYY-MM-DD') AS settled_on, note, evidence_name, evidence_content_type, created_at`;

export function toRecord(row: SettlementRow): SettlementRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    method: row.method,
    settledOn: row.settled_on,
    note: row.note,
    hasEvidence: row.evidence_name !== null,
    evidenceName: row.evidence_name,
    evidenceContentType: row.evidence_content_type,
    recordedAt: row.created_at.toISOString(),
  };
}

/** 案件的結算紀錄。還沒有（案件還沒結案）回 null。 */
export async function getSettlementRecord(tx: OrgTx, caseId: string): Promise<SettlementRecord | null> {
  const { rows } = await tx.query<SettlementRow>(
    `SELECT ${SETTLEMENT_COLUMNS} FROM org.case_settlements WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  return rows[0] ? toRecord(rows[0]) : null;
}

export interface SettlementEvidenceRef {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

/** 證明檔的位置與雜湊。沒有紀錄或沒有證明檔回 null。 */
export async function getSettlementEvidenceRef(tx: OrgTx, caseId: string): Promise<SettlementEvidenceRef | null> {
  const { rows } = await tx.query<{ evidence_key: string | null; evidence_sha256: string | null; evidence_name: string | null; evidence_content_type: string | null }>(
    `SELECT evidence_key, evidence_sha256, evidence_name, evidence_content_type
       FROM org.case_settlements WHERE case_id = $1 AND org_id = current_setting('app.org_id', true)`,
    [caseId],
  );
  const row = rows[0];
  if (!row || row.evidence_key === null || row.evidence_sha256 === null || row.evidence_name === null || row.evidence_content_type === null) return null;
  return { objectKey: row.evidence_key, sha256: row.evidence_sha256, fileName: row.evidence_name, contentType: row.evidence_content_type };
}

export type OpenEvidenceResult =
  | { status: 'ok'; bytes: Uint8Array }
  | { status: 'file_missing' }
  | { status: 'file_corrupted' };

/** 讀證明檔並核對 SHA-256。在交易外呼叫（交易內不得有檔案 I/O，ADR-0012 決議 10）。 */
export async function openSettlementEvidence(ref: SettlementEvidenceRef): Promise<OpenEvidenceResult> {
  const bytes = await getFileStore('general').read(parseObjectKey(ref.objectKey));
  if (!bytes) return { status: 'file_missing' };
  if (sha256Hex(bytes) !== ref.sha256) return { status: 'file_corrupted' };
  return { status: 'ok', bytes };
}
