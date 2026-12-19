import { appendAudit } from '../audit';
import { getCase } from '../case-store';
import { caseRuleVariantOf } from '../cases';
import { markLapsed } from '../inspection-certificates/repository';
import { advanceCaseAfterMoveOutInspection } from '../inspection-records/case-advance';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { moveOutAwaitsCertificate } from '../tenancy-records';
import { EXTERNAL_COMPLETION_COLUMNS, toExternalCompletionRecord, type ExternalCompletionRow } from './read';
import type { ExternalCompletionFailure, RecordExternalCompletionInput, RecordExternalCompletionResult } from './types';

// 記錄點交證明在系統外完成，案件進入結算中（MIL-254，事實檔 2.1 選項 A）。
// 一個動作做三件事：寫一筆紀錄、把還沒送簽的證明作廢、呼叫案件狀態機讓案件進入結算中。三件事在呼叫端的同一個交易，任一失敗一起回滾。
//
// 呼叫端必須先 authorize('inspection_certificate.record_external', ...)，而且是主辦組織的路徑。這個函式不檢查權限，只檢查案件的事實。
// 資料庫的觸發器 org.inspection_external_completions_before_insert 再檢查一次。
//
// 案件的轉移走既有的狀態機：advanceCaseAfterMoveOutInspection 帶 certificateExternallyCompleted，canAdvanceToSettling 判斷前提，
// dispatch 套用 complete_move_out_certificate_external。案件事件只有固定的 via，備註只存在 org.inspection_external_completions。
// 稽核事件也不放備註、檔名與掃描檔的 key。

interface CertificateStateRow {
  id: string;
  state: 'generated' | 'signing' | 'completed' | 'lapsed';
}

/** 資料庫的台北日期，與觸發器用同一個來源。 */
async function todayInTaipeiFromDb(tx: OrgTx): Promise<string> {
  const { rows } = await tx.query<{ d: string }>(`SELECT to_char((now() AT TIME ZONE 'Asia/Taipei')::date, 'YYYY-MM-DD') AS d`);
  return rows[0].d;
}

/**
 * 現在能不能記錄：回擋下的原因，能記錄回 null。只讀不寫（記錄時才鎖）。
 * route 在動作表因案件狀態拒絕時，用它決定回 409 的哪一種。completedOn 有值時一併檢查日期。
 */
export async function externalCompletionBlocker(
  tx: OrgTx,
  caseId: string,
  inspectionId: string,
  options: { completedOn?: string; lockCertificates?: boolean } = {},
): Promise<ExternalCompletionFailure | null> {
  const kase = await getCase(tx, caseId);
  if (!kase) return { reason: 'case_not_found' };
  // 租賃自管與委託管理案件沒有點交證明。包租、轉租與租賃代管要等證明
  if (kase.kind !== 'lease' || !moveOutAwaitsCertificate(caseRuleVariantOf({ caseKind: kase.caseKind, businessType: kase.businessType }))) {
    return { reason: 'not_applicable' };
  }
  if (kase.state !== 'move_out') return { reason: 'wrong_state' };

  const { rows: records } = await tx.query<{ kind: string; state: string }>(
    `SELECT kind, state FROM org.inspection_records WHERE id = $1 AND case_id = $2 AND org_id = current_setting('app.org_id', true)`,
    [inspectionId, caseId],
  );
  const record = records[0];
  if (!record) return { reason: 'inspection_not_found' };
  if (record.kind !== 'move_out') return { reason: 'not_move_out' };
  if (record.state !== 'confirmed') return { reason: 'inspection_not_confirmed' };

  const { rows: recorded } = await tx.query(
    `SELECT 1 FROM org.inspection_external_completions WHERE inspection_id = $1 AND org_id = current_setting('app.org_id', true)`,
    [inspectionId],
  );
  if (recorded.length > 0) return { reason: 'already_recorded' };

  const { rows: certificates } = await tx.query<CertificateStateRow>(
    `SELECT id, state FROM org.inspection_certificates
      WHERE inspection_id = $1 AND org_id = current_setting('app.org_id', true)${options.lockCertificates ? ' FOR UPDATE' : ''}`,
    [inspectionId],
  );
  if (certificates.some((c) => c.state === 'completed')) return { reason: 'certificate_completed' };
  if (certificates.some((c) => c.state === 'signing')) return { reason: 'certificate_signing' };

  if (options.completedOn !== undefined && options.completedOn > (await todayInTaipeiFromDb(tx))) return { reason: 'completed_on_in_future' };
  return null;
}

export async function recordExternalCompletion(tx: OrgTx, input: RecordExternalCompletionInput): Promise<RecordExternalCompletionResult> {
  // 鎖住案件列。同一個案件的兩個併發請求依序進來，第二個讀到的是結算中，回 wrong_state
  await tx.query(`SELECT 1 FROM org.cases WHERE id = $1 AND org_id = current_setting('app.org_id', true) FOR UPDATE`, [input.caseId]);
  const blocker = await externalCompletionBlocker(tx, input.caseId, input.inspectionId, { completedOn: input.completedOn, lockCertificates: true });
  if (blocker) return { ok: false, failure: blocker };

  // 還沒送簽的證明（已產出）不會再用到：作廢，畫面就不會留著一個送不出去的證明。已失效的不動
  const { rows: certificates } = await tx.query<CertificateStateRow>(
    `SELECT id, state FROM org.inspection_certificates WHERE inspection_id = $1 AND org_id = current_setting('app.org_id', true) AND state = 'generated'`,
    [input.inspectionId],
  );
  for (const certificate of certificates) await markLapsed(tx, certificate.id, 'discarded', null);

  const scan = input.scan;
  const { rows } = await tx.query<ExternalCompletionRow>(
    `INSERT INTO org.inspection_external_completions
       (id, org_id, case_id, inspection_id, completed_on, note, scan_key, scan_sha256, scan_name, scan_content_type, recorded_by_party_id, created_at)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7, $8, $9, $10, COALESCE($11::timestamptz, now()))
     RETURNING ${EXTERNAL_COMPLETION_COLUMNS}`,
    [
      newUlid(),
      input.caseId,
      input.inspectionId,
      input.completedOn,
      input.note,
      scan?.objectKey ?? null,
      scan?.sha256 ?? null,
      scan?.fileName ?? null,
      scan?.contentType ?? null,
      input.actorPartyId,
      input.now ?? null,
    ],
  );

  const advanced = await advanceCaseAfterMoveOutInspection(tx, {
    caseId: input.caseId,
    certificateExternallyCompleted: true,
    actorPartyId: input.actorPartyId,
    ...(input.now ? { now: input.now } : {}),
  });
  // 前提都已檢查過，狀態機不會拒絕。拒絕代表程式有誤：丟錯讓整個交易回滾
  if (!advanced.advanced) throw new Error(`案件 ${input.caseId} 在退租中卻不接受點交證明在系統外完成：${advanced.reason}`);

  await appendAudit(tx, {
    action: 'inspection_certificate.external_complete',
    object: { type: 'inspection', id: input.inspectionId },
    payload: { case_id: input.caseId, inspection_id: input.inspectionId, has_scan: scan !== null },
  });
  return { ok: true, record: toExternalCompletionRecord(rows[0]) };
}
