import { currentNotice, latestConsent, NOTICE_CATALOG, recordConsent } from '../consent';
import { newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { CoOwnerConsentList, CoOwnerConsentSummary, CoOwnerConsentView, RequestCoOwnerConsentList } from '../types';
import { getOwnerRequest } from '../mandate-requests/owner-repository';
import { CONSENT_FILE_MAX_BYTES, CONSENT_NOTICE, FORM_REQUIREMENTS_NOTE, type ConsentKind, type CoveredSelection } from './rules';
import { keepVaultReadAudit } from '../audit/vault-read';

// 共有人同意書的資料層（MIL-227 資料段一，migration 0100_co_owner_consents）。組織脈絡內呼叫。
// 目標有兩種（MIL-227 資料段二丙，migration 0100_co_owner_consents）：合約（屋主自己的租賃合約），或申請加租賃單位（業者主辦的合約，屋主補同意書）。
// 撤下與讀原檔以同意書 ID 為鍵，兩種目標共用同一個函式。
// 規則：
// - 寫入與讀原檔一律經資料庫函式（org.register_co_owner_consent、withdraw_co_owner_consent、read_co_owner_consent_file）。
//   函式同交易寫稽核事件，這裡不再寫。
// - 不新增任何回給承租人或業者的函式。其他共有人在不在平台上，這裡讀不到，也不會影響任何回應。
// - 不蒐集其他共有人的 email 與電話。

interface ListRow {
  id: string;
  seq: number;
  kind: ConsentKind;
  status: CoOwnerConsentView['status'];
  covered_row_nos: number[];
  content_type: string;
  byte_size: string | number;
  file_name: string;
  uploaded_at: Date | string;
  reject_reason: string | null;
  ended_reason: string | null;
  resolved_at: Date | string | null;
  period_start: string | null;
  period_end: string | null;
}

const LIST_COLUMNS = `id, seq, kind, status, covered_row_nos, content_type, byte_size, file_name, uploaded_at, reject_reason, ended_reason, resolved_at,
            period_start::text AS period_start, period_end::text AS period_end`;

function toView(r: ListRow): CoOwnerConsentView {
  return {
    id: r.id,
    seq: r.seq,
    kind: r.kind,
    status: r.status,
    covered_row_nos: r.covered_row_nos,
    file_name: r.file_name,
    content_type: r.content_type,
    byte_size: Number(r.byte_size),
    uploaded_at: new Date(r.uploaded_at).toISOString(),
    reject_reason: r.reject_reason,
    ended_reason: r.ended_reason,
    resolved_at: r.resolved_at ? new Date(r.resolved_at).toISOString() : null,
    period_start: r.period_start,
    period_end: r.period_end,
  };
}

/** 一份合約的同意書，新的在前。合約不存在或不是呼叫者組織的，回空陣列。 */
export async function listConsents(tx: OrgTx, contractId: string): Promise<CoOwnerConsentView[]> {
  // 日期欄位轉文字：不經過驅動程式的時區轉換，YYYY-MM-DD 原樣回來
  const { rows } = await tx.query<ListRow>(`SELECT ${LIST_COLUMNS} FROM org.list_co_owner_consents($1)`, [contractId]);
  return rows.map(toView);
}

/** 一份申請、一個租賃單位的同意書，新的在前。申請不存在、不是呼叫者組織的或不含這個單位，回空陣列（資料庫函式 org.list_request_co_owner_consents）。 */
export async function listRequestConsents(tx: OrgTx, requestId: string, unitId: string): Promise<CoOwnerConsentView[]> {
  const { rows } = await tx.query<ListRow>(`SELECT ${LIST_COLUMNS} FROM org.list_request_co_owner_consents($1, $2)`, [requestId, unitId]);
  return rows.map(toView);
}

/**
 * 屋主端的同意人數與應有部分合計（資料庫函式 registry.co_owner_consent_summary）。
 * 只回人數與分數，不回姓名與列號。合約不是呼叫者組織的，或不是租賃合約時 status 是 not_applicable。
 */
export async function getConsentSummary(tx: OrgTx, contractId: string): Promise<CoOwnerConsentSummary> {
  const { rows } = await tx.query<{ r: CoOwnerConsentSummary }>('SELECT registry.co_owner_consent_summary($1) AS r', [contractId]);
  return rows[0].r;
}

/** 申請版本的人數與應有部分合計（資料庫函式 registry.request_co_owner_consent_summary）。申請不是呼叫者組織的，或不含這個單位時 status 是 not_applicable。 */
export async function getRequestConsentSummary(tx: OrgTx, requestId: string, unitId: string): Promise<CoOwnerConsentSummary> {
  const { rows } = await tx.query<{ r: CoOwnerConsentSummary }>('SELECT registry.request_co_owner_consent_summary($1, $2) AS r', [requestId, unitId]);
  return rows[0].r;
}

/** 告知與同意狀態。agreed 為 true 代表使用者最新一筆是同意，而且是目前版本。 */
export async function noticeState(tx: OrgTx, partyId: string): Promise<CoOwnerConsentList['notice']> {
  const notice = currentNotice(NOTICE_CATALOG, CONSENT_NOTICE);
  const consent = await latestConsent(tx, { notice: CONSENT_NOTICE, subject: { partyId } });
  return {
    notice_type: CONSENT_NOTICE,
    version: notice.version,
    title: notice.title,
    text: notice.text,
    agreed: consent?.decision === 'agree' && consent.isCurrentVersion,
  };
}

/** 一份合約的同意書清單加告知狀態與上傳說明。 */
export async function getConsentList(tx: OrgTx, contractId: string, partyId: string): Promise<CoOwnerConsentList> {
  const consents = await listConsents(tx, contractId);
  return {
    contract_id: contractId,
    consents,
    has_pending: consents.some((c) => c.status === 'pending_review'),
    summary: await getConsentSummary(tx, contractId),
    notice: await noticeState(tx, partyId),
    requirements: FORM_REQUIREMENTS_NOTE,
    max_bytes: CONSENT_FILE_MAX_BYTES,
  };
}

/** 一份申請、一個租賃單位的同意書清單加告知狀態與上傳說明。形狀同 getConsentList，目標是申請加單位。 */
export async function getRequestConsentList(tx: OrgTx, requestId: string, unitId: string, partyId: string): Promise<RequestCoOwnerConsentList> {
  const consents = await listRequestConsents(tx, requestId, unitId);
  return {
    request_id: requestId,
    rental_unit_id: unitId,
    consents,
    has_pending: consents.some((c) => c.status === 'pending_review'),
    summary: await getRequestConsentSummary(tx, requestId, unitId),
    notice: await noticeState(tx, partyId),
    requirements: FORM_REQUIREMENTS_NOTE,
    max_bytes: CONSENT_FILE_MAX_BYTES,
  };
}

/** 使用者同意（或反對）共有人同意書個資告知，記錄使用者讀到的版本（呼叫端已核對是現行版）。同交易寫稽核事件（consent.record）。 */
export async function recordNoticeConsent(tx: OrgTx, partyId: string, decision: 'agree' | 'object', version: number): Promise<void> {
  await recordConsent(tx, { notice: CONSENT_NOTICE, version, subject: { partyId }, decision, source: 'in_app' });
}

export type PrecheckProblem = 'not_found' | 'not_draft' | 'consent_required' | 'pending_exists';

/**
 * 寫檔之前的檢查，省得為一定會失敗的上傳寫檔。順序固定：合約存在（含是租賃合約、有物件）、草稿、已同意告知、沒有待核對的同意書。
 * 所有權人、所有權部與涵蓋的列只有資料庫函式查得到，登記時才檢查。
 */
export async function precheckUpload(tx: OrgTx, contractId: string, partyId: string): Promise<{ ok: true } | { ok: false; problem: PrecheckProblem }> {
  const { rows } = await tx.query<{ status: string }>(
    `SELECT status FROM org.contracts WHERE id = $1 AND contract_type = 'lease' AND property_id IS NOT NULL`,
    [contractId],
  );
  if (!rows[0]) return { ok: false, problem: 'not_found' };
  if (rows[0].status !== 'draft') return { ok: false, problem: 'not_draft' };
  if (!(await noticeState(tx, partyId)).agreed) return { ok: false, problem: 'consent_required' };
  if ((await listConsents(tx, contractId)).some((c) => c.status === 'pending_review')) return { ok: false, problem: 'pending_exists' };
  return { ok: true };
}

export type RequestPrecheckProblem = 'not_found' | 'not_open' | 'consent_required' | 'pending_exists';

/**
 * 申請版本的寫檔前檢查。順序固定：申請是呼叫者組織的而且含這個單位、申請已接受、已同意告知、沒有待核對的同意書。
 * 合約已送出、所有權人、所有權部與涵蓋的列只有資料庫函式查得到，登記時才檢查。
 * 呼叫者必須是屋主組織：業者與其他組織由 route 先擋成同一個 404，這裡不會被它們呼叫。
 */
export async function precheckRequestUpload(
  tx: OrgTx,
  requestId: string,
  unitId: string,
  partyId: string,
): Promise<{ ok: true } | { ok: false; problem: RequestPrecheckProblem }> {
  const request = await getOwnerRequest(tx, requestId, new Date());
  if (!request || !request.unit_ids.includes(unitId)) return { ok: false, problem: 'not_found' };
  if (request.status !== 'accepted') return { ok: false, problem: 'not_open' };
  if (!(await noticeState(tx, partyId)).agreed) return { ok: false, problem: 'consent_required' };
  if ((await listRequestConsents(tx, requestId, unitId)).some((c) => c.status === 'pending_review')) return { ok: false, problem: 'pending_exists' };
  return { ok: true };
}

/**
 * 登記、撤下與讀原檔都寫稽核，所以在做任何事之前先鎖住案件的經手紀錄（ADR-0122 決議 4）。
 * 回 false 時案件已經換手，呼叫端回「不存在」。沒有掛案件的合約與綁申請的同意書不必鎖，回 true。
 */
async function lockCustody(tx: OrgTx, kind: 'contract' | 'co_owner_consent', id: string): Promise<boolean> {
  const { rows } = await tx.query<{ ok: boolean }>('SELECT org.lock_handled_record($1, $2) AS ok', [kind, id]);
  return rows[0].ok;
}

export interface StoredConsentFile {
  /** 同意書 ID，也是 FileStore 檔名。 */
  id: string;
  objectKey: string;
  sha256: string;
  byteSize: number;
  contentType: string;
  fileName: string;
}

export type RegisterOutcome =
  | 'registered'
  | 'not_found'
  | 'not_draft'
  | 'not_open'
  | 'not_owner'
  | 'pending_exists'
  | 'no_roster'
  | 'signer_not_on_roster'
  | 'rows_invalid';

export interface RegisterResult {
  outcome: RegisterOutcome;
  /** rows_invalid 時是涵蓋的列的問題碼（registry.co_owner_covered_rows_problem）。 */
  detail: string | null;
}

/**
 * 登記一份同意書（資料庫函式 org.register_co_owner_consent）。呼叫前先 precheckUpload，並把檔案存進 FileStore。
 * 回傳不是 registered 時，呼叫端必須刪掉剛寫的檔。涵蓋的列的遮罩姓名與登記次序由資料庫從所有權部取，不取自呼叫端。
 */
export async function registerConsent(
  tx: OrgTx,
  contractId: string,
  kind: ConsentKind,
  covered: readonly CoveredSelection[],
  file: StoredConsentFile,
): Promise<RegisterResult> {
  if (!(await lockCustody(tx, 'contract', contractId))) return { outcome: 'not_found', detail: null };
  const { rows } = await tx.query<{ outcome: RegisterOutcome; detail: string | null }>(
    'SELECT * FROM org.register_co_owner_consent($1, $2, $3, $4::jsonb, $5, $6, $7, $8, $9)',
    [
      file.id,
      contractId,
      kind,
      JSON.stringify(covered.map((c) => ({ row_no: c.rowNo, holder_masked: c.holderMasked }))),
      file.objectKey,
      file.sha256,
      file.byteSize,
      file.contentType,
      file.fileName,
    ],
  );
  return { outcome: rows[0].outcome, detail: rows[0].detail };
}

/**
 * 登記一份申請版本的同意書（資料庫函式 org.register_request_co_owner_consent）。前置與回傳同 registerConsent，
 * 另有 not_open（申請不是已接受，或合約已送出）。呼叫前先 precheckRequestUpload，並把檔案存進 FileStore。
 */
export async function registerRequestConsent(
  tx: OrgTx,
  requestId: string,
  unitId: string,
  kind: ConsentKind,
  covered: readonly CoveredSelection[],
  file: StoredConsentFile,
): Promise<RegisterResult> {
  const { rows } = await tx.query<{ outcome: RegisterOutcome; detail: string | null }>(
    'SELECT * FROM org.register_request_co_owner_consent($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9, $10)',
    [
      file.id,
      requestId,
      unitId,
      kind,
      JSON.stringify(covered.map((c) => ({ row_no: c.rowNo, holder_masked: c.holderMasked }))),
      file.objectKey,
      file.sha256,
      file.byteSize,
      file.contentType,
      file.fileName,
    ],
  );
  return { outcome: rows[0].outcome, detail: rows[0].detail };
}

export type WithdrawResult = { outcome: 'withdrawn'; objectKey: string } | { outcome: 'not_found' | 'not_pending' };

/** 撤下待核對的同意書（資料庫函式 org.withdraw_co_owner_consent）。成功時回檔案 key，呼叫端在提交後刪檔。 */
export async function withdrawConsent(tx: OrgTx, consentId: string): Promise<WithdrawResult> {
  if (!(await lockCustody(tx, 'co_owner_consent', consentId))) return { outcome: 'not_found' };
  const { rows } = await tx.query<{ outcome: 'withdrawn' | 'not_found' | 'not_pending'; object_key: string | null }>(
    'SELECT * FROM org.withdraw_co_owner_consent($1)',
    [consentId],
  );
  const row = rows[0];
  if (row.outcome === 'withdrawn') return { outcome: 'withdrawn', objectKey: row.object_key! };
  return { outcome: row.outcome };
}

export interface OpenedConsentFile {
  key: string;
  sha256: string;
  contentType: string;
  fileName: string;
}

/**
 * 開啟原檔：資料庫函式 org.read_co_owner_consent_file 在同交易寫稽核事件（vault.read），再回 key。
 * 找不到同意書（含別的組織的、已撤下的）回 null，且不寫事件。
 */
export async function openConsentFile(tx: OrgTx, consentId: string): Promise<OpenedConsentFile | null> {
  if (!(await lockCustody(tx, 'co_owner_consent', consentId))) return null;
  const { rows } = await tx.query<{ object_key: string; sha256: string; content_type: string; file_name: string }>(
    'SELECT object_key, sha256, content_type, file_name FROM org.read_co_owner_consent_file($1)',
    [consentId],
  );
  if (!rows[0]) return null;
  keepVaultReadAudit();
  return { key: rows[0].object_key, sha256: rows[0].sha256, contentType: rows[0].content_type, fileName: rows[0].file_name };
}

/** 新的同意書 ID。 */
export const newConsentId = (): string => newUlid();
