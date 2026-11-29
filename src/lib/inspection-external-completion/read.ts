import { getFileStore, parseObjectKey, sha256Hex } from '../file-store';
import type { OrgTx } from '../pg/with-tx';
import type { ExternalCompletionRecord } from './types';

// 點交證明在系統外完成的紀錄的讀取（MIL-254）。查詢明確限定目前組織，再加 RLS。
// 呼叫端必須先 authorize('inspection_certificate.read_external', ...)，而且是主辦組織的路徑：
// 這張表開了承租人與出租人的成員讀取政策，備註與掃描檔只有主辦組織的 route 回傳。

export interface ExternalCompletionRow {
  id: string;
  case_id: string;
  inspection_id: string;
  completed_on: string;
  note: string;
  scan_name: string | null;
  scan_content_type: string | null;
  created_at: Date;
}

export const EXTERNAL_COMPLETION_COLUMNS = `id, case_id, inspection_id, to_char(completed_on, 'YYYY-MM-DD') AS completed_on, note, scan_name, scan_content_type, created_at`;

export function toExternalCompletionRecord(row: ExternalCompletionRow): ExternalCompletionRecord {
  return {
    id: row.id,
    caseId: row.case_id,
    inspectionId: row.inspection_id,
    completedOn: row.completed_on,
    note: row.note,
    hasScan: row.scan_name !== null,
    scanName: row.scan_name,
    scanContentType: row.scan_content_type,
    recordedAt: row.created_at.toISOString(),
  };
}

/** 一筆點交紀錄的記錄。還沒有回 null。 */
export async function getExternalCompletion(tx: OrgTx, caseId: string, inspectionId: string): Promise<ExternalCompletionRecord | null> {
  const { rows } = await tx.query<ExternalCompletionRow>(
    `SELECT ${EXTERNAL_COMPLETION_COLUMNS} FROM org.inspection_external_completions
      WHERE case_id = $1 AND inspection_id = $2 AND org_id = current_setting('app.org_id', true)`,
    [caseId, inspectionId],
  );
  return rows[0] ? toExternalCompletionRecord(rows[0]) : null;
}

export interface ExternalCompletionScanRef {
  objectKey: string;
  sha256: string;
  fileName: string;
  contentType: string;
}

/** 掃描檔的位置與雜湊。沒有記錄或沒有掃描檔回 null。 */
export async function getExternalCompletionScanRef(tx: OrgTx, caseId: string, inspectionId: string): Promise<ExternalCompletionScanRef | null> {
  const { rows } = await tx.query<{ scan_key: string | null; scan_sha256: string | null; scan_name: string | null; scan_content_type: string | null }>(
    `SELECT scan_key, scan_sha256, scan_name, scan_content_type FROM org.inspection_external_completions
      WHERE case_id = $1 AND inspection_id = $2 AND org_id = current_setting('app.org_id', true)`,
    [caseId, inspectionId],
  );
  const row = rows[0];
  if (!row || row.scan_key === null || row.scan_sha256 === null || row.scan_name === null || row.scan_content_type === null) return null;
  return { objectKey: row.scan_key, sha256: row.scan_sha256, fileName: row.scan_name, contentType: row.scan_content_type };
}

export type OpenScanResult = { status: 'ok'; bytes: Uint8Array } | { status: 'file_missing' } | { status: 'file_corrupted' };

/** 讀掃描檔並核對 SHA-256。在交易外呼叫（交易內不得有檔案 I/O，ADR-0012 決議 10）。 */
export async function openExternalCompletionScan(ref: ExternalCompletionScanRef): Promise<OpenScanResult> {
  const bytes = await getFileStore('general').read(parseObjectKey(ref.objectKey));
  if (!bytes) return { status: 'file_missing' };
  if (sha256Hex(bytes) !== ref.sha256) return { status: 'file_corrupted' };
  return { status: 'ok', bytes };
}
