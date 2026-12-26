import type { DocumentSubjectFacts } from '../case-model';
import { buildCaseEvent } from '../cases';
import type { OrgTx } from '../pg/with-tx';
import { SIGNING_STATUSES } from '../types';
import { insertCaseEvent } from './repository';
import type { CaseActor } from './types';

// 案件的文件項目（#855，ADR-0112 決議 2）。一個項目最多對到一個簽署標的：合約，或 org.documents 的附件二、說明書。
// 狀態不存：這裡只讀簽署標的目前的情況，項目的狀態由 src/lib/case-model 推導。

export type DocumentSubjectType = 'contract' | 'sublease_consent' | 'property_disclosure';

export interface CaseDocumentRecord {
  requirementKey: string;
  completionMethod: 'online' | 'paper' | 'auto';
  subjectType: DocumentSubjectType | null;
  subjectId: string | null;
  /** 簽署標的目前的情況。沒有標的是 null。 */
  state: DocumentSubjectFacts['state'] | null;
}

interface Row {
  requirement_key: string;
  completion_method: CaseDocumentRecord['completionMethod'];
  subject_type: DocumentSubjectType | null;
  subject_id: string | null;
  contract_status: string | null;
  document_status: DocumentSubjectFacts['state'] | null;
}

/** 合約的狀態換成簽署標的的情況。等任何一方簽都是「簽署中」。 */
export function subjectStateOfContract(status: string): DocumentSubjectFacts['state'] {
  switch (status) {
    case 'draft':
    case 'completed':
    case 'declined':
    case 'voided':
      return status;
    default:
      return 'signing';
  }
}

/** 案件已有列的文件項目。看不到的案件回空陣列（RLS）。 */
export async function listCaseDocuments(tx: OrgTx, caseId: string): Promise<CaseDocumentRecord[]> {
  const { rows } = await tx.query<Row>(
    `SELECT d.requirement_key, d.completion_method, d.subject_type, d.subject_id, c.status AS contract_status, o.status AS document_status
       FROM org.case_documents d
       LEFT JOIN org.contracts c ON c.org_id = d.org_id AND c.id = d.contract_id
       LEFT JOIN org.documents o ON o.org_id = d.org_id AND o.id = d.document_id
      WHERE d.case_id = $1 ORDER BY d.requirement_key`,
    [caseId],
  );
  return rows.map((r) => ({
    requirementKey: r.requirement_key,
    completionMethod: r.completion_method,
    subjectType: r.subject_type,
    subjectId: r.subject_id,
    state: r.contract_status !== null ? subjectStateOfContract(r.contract_status) : r.document_status,
  }));
}

/** 案件有沒有任何一份合約（#1664）或附件二（#1667）在簽署中，不只看文件項目目前指向的那一份。 */
export async function hasSubjectInSigning(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(
    `SELECT 1 FROM org.contracts WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND status = ANY($2::text[])
     UNION ALL
     SELECT 1 FROM org.documents WHERE case_id = $1 AND org_id = current_setting('app.org_id', true) AND document_type = 'sublease_consent' AND status = 'signing'
     LIMIT 1`,
    [caseId, [...SIGNING_STATUSES]],
  );
  return rows.length > 0;
}

/** 仲介成交：平台把有生效委託租賃案件的經紀業者帶入居間（ADR-0106 決議 8）。 */
export async function isBrokeredCase(tx: OrgTx, caseId: string): Promise<boolean> {
  const { rows } = await tx.query(`SELECT 1 FROM org.case_links WHERE case_id = $1 AND kind = 'brokered_under'`, [caseId]);
  return rows.length > 0;
}

/**
 * 文件項目改指向這份文件，並寫 `document_attached` 事件。合約走 `attachContract`。
 * 拒簽或撤回之後的新草稿也用這裡：一個項目只指向目前的那一份，舊的那一份留在 org.documents。
 */
export async function attachDocument(
  tx: OrgTx,
  caseId: string,
  document: { requirementKey: string; subjectType: Exclude<DocumentSubjectType, 'contract'>; subjectId: string; derivedFrom?: string | null },
  options: { now?: Date; actor?: CaseActor } = {},
): Promise<void> {
  const now = options.now ?? new Date();
  await tx.query(
    `INSERT INTO org.case_documents (org_id, case_id, requirement_key, subject_type, subject_id)
     VALUES (current_setting('app.org_id', true), $1, $2, $3, $4)
     ON CONFLICT (org_id, case_id, requirement_key) DO UPDATE SET subject_type = EXCLUDED.subject_type, subject_id = EXCLUDED.subject_id`,
    [caseId, document.requirementKey, document.subjectType, document.subjectId],
  );
  await insertCaseEvent(tx, caseId, {
    event: buildCaseEvent('document_attached', now, {
      requirementKey: document.requirementKey,
      documentId: document.subjectId,
      derivedFrom: document.derivedFrom ?? null,
    }),
    actorPartyId: options.actor?.partyId ?? null,
  });
}

/** 文件項目的完成方式：線上、紙本或平台自動完成。項目還沒有列時建立。 */
export async function setCompletionMethod(tx: OrgTx, caseId: string, requirementKey: string, method: CaseDocumentRecord['completionMethod']): Promise<void> {
  await tx.query(
    `INSERT INTO org.case_documents (org_id, case_id, requirement_key, completion_method)
     VALUES (current_setting('app.org_id', true), $1, $2, $3)
     ON CONFLICT (org_id, case_id, requirement_key) DO UPDATE SET completion_method = EXCLUDED.completion_method`,
    [caseId, requirementKey, method],
  );
}
