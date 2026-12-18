import { setCompletionMethod } from '../case-store/documents';
import { dispatch } from '../case-store/dispatch';
import type { DispatchResult } from '../case-store/types';
import type { OrgTx } from '../pg/with-tx';
import type { ProgressOutcome } from '../signing-module/progress';
import { currentDocument, moveDocument, REQUIREMENT_OF } from './repository';

// 紙本簽署的附件二（#855，ADR-0111 決議 6）。紙本的包租契約書列印時，附件二接在最後面，一起簽章、一起掃描上傳。
// 出租人確認掃描檔時，確認的是兩份，所以附件二不另建簽署任務，狀態跟著契約書走，完成方式記成紙本。

/** 紙本契約書送出時，附件二一起進入簽署中。和契約書的送簽同一個交易。 */
export async function sendConsentOnPaper(tx: OrgTx, caseId: string, documentId: string, at: Date): Promise<void> {
  if (!(await moveDocument(tx, documentId, 'signing', at))) throw new Error(`附件二 ${documentId} 不是草稿，不能隨紙本契約書送出`);
  await setCompletionMethod(tx, caseId, REQUIREMENT_OF.sublease_consent, 'paper');
  await dispatch(tx, caseId, { type: 'document_sent', documentId }, { now: at });
}

/**
 * 契約書有結果時，把隨它送出的紙本附件二結束成同一個結果。線上簽署的附件二有自己的簽署任務，不受影響。
 * 在契約書的結果交給案件之後呼叫。兩份都完成時，案件由這裡推進成生效，所以回傳轉移的結果，呼叫端照它做生效後的處理。
 */
export async function settlePaperConsent(tx: OrgTx, caseId: string, outcome: ProgressOutcome, at: Date, recordedAt: Date = at): Promise<DispatchResult | null> {
  if (outcome.type === 'signer_signed') return null;
  const { rows } = await tx.query<{ completion_method: string }>(`SELECT completion_method FROM org.case_documents WHERE case_id = $1 AND requirement_key = $2`, [
    caseId,
    REQUIREMENT_OF.sublease_consent,
  ]);
  if (rows[0]?.completion_method !== 'paper') return null;
  const document = await currentDocument(tx, caseId, 'sublease_consent');
  if (document?.status !== 'signing' || !(await moveDocument(tx, document.id, outcome.type, at, recordedAt))) return null;
  const documentId = document.id;
  return dispatch(
    tx,
    caseId,
    outcome.type === 'completed' ? { type: 'document_completed', documentId } : outcome.type === 'declined' ? { type: 'document_declined', documentId, reason: outcome.reason ?? null } : { type: 'document_voided', documentId },
    { now: at, recordedAt },
  );
}
