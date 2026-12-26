import { appendAudit } from '../audit';
import type { DocumentSubjectFacts } from '../case-model';
import { attachDocument, dispatch, setCompletionMethod, type CaseActor, type DocumentSubjectType } from '../case-store';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { SubleaseConsent } from '../sublease-consent';

// 不是合約的簽署文件（#855，ADR-0112 決議 5、6）：附件二（轉租同意確認書）與不動產說明書。
// 送簽之後內容不得改寫，由資料庫的 org.documents_guard 擋下。拒簽或撤回之後另建一份新草稿，舊的那一份留著。

export type CaseDocumentType = Exclude<DocumentSubjectType, 'contract'>;

/** 各種文件對應的文件項目。 */
export const REQUIREMENT_OF: Readonly<Record<CaseDocumentType, string>> = {
  sublease_consent: 'master_lease.sublease_consent',
  property_disclosure: 'lease.property_disclosure',
};

export interface DocumentFile {
  key: string;
  sha256: string;
  name: string;
  byteSize: number;
}

export interface CaseDocument {
  id: string;
  caseId: string;
  type: CaseDocumentType;
  status: DocumentSubjectFacts['state'];
  sourceContractId: string | null;
  fieldValues: Record<string, unknown>;
  file: DocumentFile | null;
  derivedFrom: string | null;
  completedAt: string | null;
  createdAt: string;
}

interface Row {
  id: string;
  case_id: string;
  document_type: CaseDocumentType;
  status: CaseDocument['status'];
  source_contract_id: string | null;
  field_values: Record<string, unknown>;
  file_key: string | null;
  file_sha256: string | null;
  file_name: string | null;
  file_byte_size: number | null;
  derived_from: string | null;
  completed_at: Date | null;
  created_at: Date;
}

const toDocument = (r: Row): CaseDocument => ({
  id: r.id,
  caseId: r.case_id,
  type: r.document_type,
  status: r.status,
  sourceContractId: r.source_contract_id,
  fieldValues: r.field_values,
  file: r.file_key === null ? null : { key: r.file_key, sha256: r.file_sha256!, name: r.file_name!, byteSize: r.file_byte_size! },
  derivedFrom: r.derived_from,
  completedAt: r.completed_at ? r.completed_at.toISOString() : null,
  createdAt: r.created_at.toISOString(),
});

const COLUMNS = `id, case_id, document_type, status, source_contract_id, field_values, file_key, file_sha256, file_name, file_byte_size, derived_from, completed_at, created_at`;

export async function getDocument(tx: OrgTx, id: string, options: { lock?: boolean } = {}): Promise<CaseDocument | null> {
  const { rows } = await tx.query<Row>(
    `SELECT ${COLUMNS} FROM org.documents WHERE id = $1 AND org_id = current_setting('app.org_id', true)${options.lock ? ' FOR UPDATE' : ''}`,
    [id],
  );
  return rows[0] ? toDocument(rows[0]) : null;
}

/** 案件的文件項目目前指向的那一份。還沒建立回 null。 */
export async function currentDocument(tx: OrgTx, caseId: string, type: CaseDocumentType): Promise<CaseDocument | null> {
  const { rows } = await tx.query<{ subject_id: string | null }>(`SELECT subject_id FROM org.case_documents WHERE case_id = $1 AND requirement_key = $2`, [
    caseId,
    REQUIREMENT_OF[type],
  ]);
  return rows[0]?.subject_id ? getDocument(tx, rows[0].subject_id) : null;
}

const REPLACED_REASON = '契約內容已改變，要重新簽署';

/** 案件有沒有契約書以外的文件在簽署中。 */
export async function hasDocumentInSigning(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM org.documents WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND status = 'signing' LIMIT 1`, [caseId]);
  return rows.length > 0;
}

/** 案件在簽署中的每一份附件二，較早的在前。正常只有一份；#1673 之前兩個人同時重送，會留下兩份。 */
export async function consentsInSigning(tx: OrgTx, caseId: string): Promise<string[]> {
  const { rows } = await tx.query<{ id: string }>(
    `SELECT id FROM org.documents WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND document_type = 'sublease_consent' AND status = 'signing' ORDER BY created_at, id`,
    [caseId],
  );
  return rows.map((r) => r.id);
}

/** 文件是不是送簽處理中：已開始建立簽署任務，結果還沒寫回。超過 10 分鐘不算。規則只在資料庫的 org.subject_sending（0523）。 */
export async function isDocumentSending(tx: OrgTx, document: Pick<CaseDocument, 'id' | 'type'>): Promise<boolean> {
  const { rows } = await tx.query<{ sending: boolean }>(`SELECT org.subject_sending(current_setting('app.org_id', true), $1, $2) AS sending`, [document.type, document.id]);
  return rows[0].sending;
}

export interface DraftContent {
  sourceContractId?: string | null;
  fieldValues?: SubleaseConsent | Record<string, never>;
  file?: DocumentFile | null;
}

/**
 * 寫入草稿的內容。目前的那一份還是草稿就改它，否則另建一份並讓文件項目指向它。
 * 已送簽或已完成的那一份不能取代：回 `locked`。
 */
export async function saveDocumentDraft(
  tx: OrgTx,
  caseId: string,
  type: CaseDocumentType,
  content: DraftContent,
  options: { now?: Date; actor?: CaseActor; /** 已完成的那一份內容不合用時，另建一份取代它。舊的留著（ADR-0006）。 */ replaceCompleted?: boolean } = {},
): Promise<{ ok: true; id: string } | { ok: false; reason: 'locked'; status: CaseDocument['status'] }> {
  const now = options.now ?? new Date();
  const current = await currentDocument(tx, caseId, type);
  if (current && (current.status === 'signing' || (current.status === 'completed' && !options.replaceCompleted))) return { ok: false, reason: 'locked', status: current.status };
  // 已完成的那一份不再算數：案件沒有別的文件在簽或已完成時，先回草稿，契約書才送得出去（ADR-0112 決議 4）
  if (current?.status === 'completed') await dispatch(tx, caseId, { type: 'document_voided', documentId: current.id, reason: REPLACED_REASON }, { now });
  // 上一次是紙本時改回線上。紙本送出時再記成紙本（paper.ts）
  if (current) await setCompletionMethod(tx, caseId, REQUIREMENT_OF[type], 'online');
  const { file = current?.status === 'draft' ? current.file : null } = content;
  const values = [JSON.stringify(content.fieldValues ?? {}), content.sourceContractId ?? null, file?.key ?? null, file?.sha256 ?? null, file?.name ?? null, file?.byteSize ?? null, now.toISOString()];
  if (current?.status === 'draft') {
    await tx.query(
      `UPDATE org.documents SET field_values = $2::jsonb, source_contract_id = $3, file_key = $4, file_sha256 = $5, file_name = $6, file_byte_size = $7, updated_at = $8 WHERE id = $1`,
      [current.id, ...values],
    );
    return { ok: true, id: current.id };
  }
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.documents (id, org_id, case_id, document_type, field_values, source_contract_id, file_key, file_sha256, file_name, file_byte_size, created_at, updated_at, derived_from)
     VALUES ($1, current_setting('app.org_id', true), $9, $10, $2::jsonb, $3, $4, $5, $6, $7, $8, $8, $11)`,
    [id, ...values, caseId, type, current?.id ?? null],
  );
  await attachDocument(tx, caseId, { requirementKey: REQUIREMENT_OF[type], subjectType: type, subjectId: id, derivedFrom: current?.id ?? null }, options);
  // payload 只放種類與 ID，不放檔名與內容
  await appendAudit(tx, { action: 'case_document.create', object: { type: 'case', id: caseId }, payload: { document_id: id, document_type: type } });
  return { ok: true, id };
}

/**
 * 狀態只照 draft、signing、完成或失敗的方向走，資料庫的守門再擋一次。對不上目前狀態時回 false。
 * at 是事件時間（完成時間 completed_at）。服務商重送的事件時間可能很早，這一列的更新時間（updated_at）用 recordedAt（處理當下）；沒傳時等於 at。
 */
export async function moveDocument(tx: OrgTx, id: string, to: Exclude<CaseDocument['status'], 'draft'>, at: Date, recordedAt: Date = at): Promise<boolean> {
  const from = to === 'signing' ? 'draft' : 'signing';
  const { rows } = await tx.query(
    `UPDATE org.documents SET status = $2, updated_at = $5, completed_at = CASE WHEN $2 = 'completed' THEN $3::timestamptz END
      WHERE id = $1 AND status = $4 AND org_id = current_setting('app.org_id', true) RETURNING id`,
    [id, to, at.toISOString(), from, recordedAt.toISOString()],
  );
  return rows.length > 0;
}
