import type { NextRequest } from 'next/server';
import { checkAccess } from '../authorize';
import { caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { jsonError, readJson } from '../http';
import type { OrgTx } from '../pg/with-tx';
import { Unauthenticated, type RequestContext } from '../request-context';
import { externalCompletionBlocker } from './record';
import type { ExternalCompletionFailure } from './types';

// 點交證明在系統外完成 route 共用的小工具（MIL-254）。

export type ExternalCompletionRouteCtx = { params: Promise<{ id: string; inspectionId: string }> };

/**
 * 對外的回應。權限不足、別的組織的案件與不存在的案件由呼叫端回 caseNotFound()，不經過這裡。
 * 走到這裡的人已經是主辦組織有寫入權限的成員，看到案件的狀態與種類不洩漏任何東西。
 * 錯誤碼是畫面用的清單：not_applicable、wrong_state、not_move_out、inspection_not_confirmed、certificate_signing、
 * certificate_completed、already_recorded、completed_on_in_future，加上 404 的點交紀錄不存在。
 */
export function externalCompletionFailureResponse(failure: ExternalCompletionFailure): Response {
  switch (failure.reason) {
    case 'case_not_found':
      return caseNotFound();
    case 'inspection_not_found':
      return jsonError(404, '點交紀錄不存在');
    case 'not_applicable':
      return jsonError(409, '租賃自管與委託管理案件沒有點交證明', 'not_applicable');
    case 'wrong_state':
      return jsonError(409, '案件必須在退租中，才能記錄點交證明在系統外完成', 'wrong_state');
    case 'not_move_out':
      return jsonError(409, '只有退租點交能記錄點交證明在系統外完成', 'not_move_out');
    case 'inspection_not_confirmed':
      return jsonError(409, '退租點交必須已確認，才能記錄點交證明在系統外完成', 'inspection_not_confirmed');
    case 'certificate_signing':
      return jsonError(409, '點交證明還在簽署中，請先撤回，才能記錄在系統外完成', 'certificate_signing');
    case 'certificate_completed':
      return jsonError(409, '點交證明已經簽署完成，不需要記錄在系統外完成', 'certificate_completed');
    case 'already_recorded':
      return jsonError(409, '這筆退租點交已經記錄過點交證明在系統外完成', 'already_recorded');
    case 'completed_on_in_future':
      return jsonError(422, '完成日期不得晚於今天', 'completed_on_in_future');
  }
}

export type RecordAccess =
  /** 通過，而且能記錄。 */
  | { kind: 'allowed' }
  /** 身分與角色都通過，只是案件的狀態或事實不符：呼叫端回 409。 */
  | { kind: 'blocked'; failure: ExternalCompletionFailure }
  /** 其他一律當作案件不存在。 */
  | { kind: 'denied' };

/** 只因案件狀態被拒絕的原因碼：身分與角色都通過（檢查順序見 access/README.md）。 */
const STATE_DENIALS: readonly string[] = ['state_not_allowed', 'case_closed_read_only'];

/**
 * `inspection_certificate.record_external` 的權限與事實檢查。只讀不寫。
 * 動作表只在退租中放行，但案件不在退租中時要回 409，不是 404：身分與角色通過的主辦組織成員才會走到那個分支，
 * decideAccess 的檢查順序（成員、動作授予、viewer 寫入、組織角色都排在案件狀態之前）保證不洩漏任何東西。
 * 委託無效也排在案件狀態之前，所以委託結束之後，案件不在退租中也回 denied，不是 409（#1676）。終態的案件仍是 409。
 * 動作表通過後，再檢查點交紀錄與證明的事實（不能記錄時回 blocked）。
 * 接著在同一個交易記錄時傳 `forWrite: true`（同 `checkAccess`）。
 */
export async function checkRecordAccess(tx: OrgTx, caseId: string, inspectionId: string, options: { completedOn?: string; forWrite?: boolean } = {}): Promise<RecordAccess> {
  const access = await checkAccess(tx, 'inspection_certificate.record_external', { type: 'case', id: caseId }, { forWrite: options.forWrite });
  if (!access.allowed) {
    if (!STATE_DENIALS.includes(access.forbidden.reason)) return { kind: 'denied' };
    // 查不到原因（剛好被別的請求推進）時，也回案件不在退租中
    return { kind: 'blocked', failure: (await externalCompletionBlocker(tx, caseId, inspectionId)) ?? { reason: 'wrong_state' } };
  }
  if (access.grant.via !== 'host_org') return { kind: 'denied' };
  const blocker = await externalCompletionBlocker(tx, caseId, inspectionId, options);
  return blocker ? { kind: 'blocked', failure: blocker } : { kind: 'allowed' };
}

/** 讀請求。multipart 的值都是字串，檔案另外取出（欄位名 scan）。 */
export async function readExternalCompletionBody(request: NextRequest): Promise<{ fields: unknown; file: File | null } | { error: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    return { fields: await readJson(request), file: null };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { error: jsonError(400, '無法讀取上傳的表單') };
  }
  const fields: Record<string, unknown> = {};
  let file: File | null = null;
  for (const [key, value] of form.entries()) {
    if (typeof value === 'string') fields[key] = value;
    else if (key === 'scan' && value.size > 0) file = value;
  }
  return { fields, file };
}

/**
 * 組織身分的請求脈絡。沒有登入回 401。沒有組織身分的人（承租人、屋主的個人身分、營運者）
 * 不可能是主辦組織的成員，回應與案件不存在相同。
 */
export async function orgContextOrNotFound(): Promise<{ rc: Extract<RequestContext, { kind: 'org' }> } | { response: Response }> {
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return { response: jsonError(401, error.message) };
    throw error;
  }
  if (rc.kind !== 'org') return { response: caseNotFound() };
  return { rc };
}
