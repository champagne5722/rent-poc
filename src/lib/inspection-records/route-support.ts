import type { NextRequest } from 'next/server';
import type { ActionId } from '../access';
import { authorize, Forbidden, forbiddenResponse, type AccessGrant } from '../authorize';
import { withCaseMemberTx, type CaseMemberTx } from '../case-store';
import { caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { jsonError, jsonOk, readJson } from '../http';
import { PHOTO_ERROR_MESSAGES, readPhotoUpload, type PhotoUpload } from '../file-store';
import { dispatchNotificationEmail, type NotifyReceipt } from '../notifications';
import { inOrgTxAs } from '../org-route';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import type { RequestContext } from '../request-context';
import { MAX_PHOTOS_PER_SUPPLEMENT, MISSING_MESSAGES } from './content';
import type { InspectionAudience, InspectionView } from './types';
import type { CreateFailure, DraftFailure, PhotoFailure, PhotoFile, SubmitFailure, SupplementFailure } from './repository';

// 點交 route 共用的小工具（MIL-135）。出租方的 route 在主辦組織的脈絡內寫入，承租人的 route 在 /api/tenant 底下走 withCaseMemberTx。

export const recordNotFound = () => jsonError(404, '點交紀錄不存在');

export type InspectionRouteCtx = { params: Promise<{ id: string; inspectionId: string }> };
export type InspectionPhotoRouteCtx = { params: Promise<{ id: string; inspectionId: string; photoId: string }> };

/** 路徑上的 ID。任何一個格式不是 ULID 回 null，呼叫端回案件不存在，與不存在的 ID 同一個回應（P0-02 AC1）。 */
export async function idsOf(params: Promise<{ id: string; inspectionId?: string; photoId?: string }>): Promise<{ caseId: string; inspectionId: string; photoId: string } | null> {
  const { id, inspectionId = '', photoId = '' } = await params;
  if (!isUlid(id)) return null;
  if (inspectionId !== '' && !isUlid(inspectionId)) return null;
  if (photoId !== '' && !isUlid(photoId)) return null;
  return { caseId: id, inspectionId, photoId };
}

/**
 * 出租方路徑：權限通過，而且是主辦組織的成員（grant.via 是 host_org）。
 * 以案件成員身分（別的組織的屋主）通過動作表也不放行寫入：交易的組織脈絡不是案件的組織，寫不進去，回應與沒有權限相同。
 * 代管案件的業者要委託範圍含點交才放行（MIL-212 資料段二），沒有生效中的委託或範圍不含時 authorize() 拒絕，回應與案件不存在相同。
 */
export async function inHostOrgTx(
  action: Extract<ActionId, 'inspection.record' | 'inspection.read'>,
  caseId: string,
  handler: (tx: OrgTx, rc: Extract<RequestContext, { kind: 'org' }>, grant: AccessGrant) => Promise<Response>,
): Promise<Response> {
  return inOrgTxAs(async (tx, rc) => {
    const grant = await authorize(tx, action, { type: 'case', id: caseId });
    if (grant.via !== 'host_org') return caseNotFound();
    return handler(tx, rc, grant);
  });
}

/**
 * 讀取的 route 骨架。主辦組織的成員讀自己組織的資料（含草稿）。
 * 其他案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係看全部，承租人關係看不到草稿。
 * read 回 null 代表找不到，回 404。授權與讀取在不同的交易，不得巢狀。
 */
export async function readInspectionResponse(
  caseId: string,
  read: (tx: OrgTx, caseId: string, audience: InspectionAudience) => Promise<InspectionView[] | InspectionView | { id: string } | null>,
): Promise<Response> {
  const holder: { via: string | null } = { via: null };
  const first = await inOrgTxAs(async (tx) => {
    holder.via = (await authorize(tx, 'inspection.read', { type: 'case', id: caseId })).via;
    return jsonOk({ ok: true });
  });
  if (holder.via === null) return first;
  const respond = (value: Awaited<ReturnType<typeof read>>) => (value === null ? recordNotFound() : jsonOk({ data: value }));
  if (holder.via === 'host_org') {
    return inHostOrgTx('inspection.read', caseId, async (tx) => respond(await read(tx, caseId, 'lessor')));
  }
  const rc = await requestContext();
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'inspection.read' }, async (tx: CaseMemberTx) =>
      respond(await read(tx, tx.caseId, tx.relations.includes('lessor') ? 'lessor' : 'lessee')),
    );
  } catch (error) {
    // 不是成員、被動作表拒絕與案件不存在是同一個回應
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

/** 提交之後派送 email。失敗的列留在 outbox，由排程重試，不影響已提交的業務資料。 */
export async function dispatchNotices(orgId: string, notices: readonly NotifyReceipt[]): Promise<void> {
  for (const notice of notices) {
    if (!notice.outboxId) continue;
    try {
      await dispatchNotificationEmail(orgId, notice.outboxId);
    } catch (error) {
      console.error('[inspection] 通知 email 派送失敗', error);
    }
  }
}

export function createFailureResponse(reason: CreateFailure): Response {
  switch (reason) {
    case 'not_applicable':
      return jsonError(409, '委託管理案件沒有承租人，不適用入住點交', 'not_applicable');
    case 'kind_not_supported':
      return jsonError(400, '目前只能建立入住點交', 'kind_not_supported');
    case 'wrong_state':
      return jsonError(409, '案件必須在生效中，才能建立入住點交', 'wrong_state');
    case 'no_completed_contract':
      return jsonError(409, '合約尚未完成簽署，還不能建立入住點交', 'no_completed_contract');
    case 'already_exists':
      return jsonError(409, '這個案件已經有入住點交了', 'already_exists');
    case 'equipment_too_large':
      return jsonError(422, '合約的設備附件列數超過上限，不能建立入住點交', 'equipment_too_large');
  }
}

export function draftFailureResponse(reason: DraftFailure | PhotoFailure): Response {
  switch (reason) {
    case 'not_found':
      return recordNotFound();
    case 'immutable_use_supplement':
      return jsonError(409, '已送出的點交紀錄不能修改，請新增補充紀錄', 'immutable_use_supplement');
    case 'unknown_row':
      return jsonError(400, '設備列不存在，rowNo 必須是這份點交紀錄的設備列', 'unknown_row');
    case 'too_many':
      return jsonError(409, '照片張數已達上限', 'too_many');
  }
}

export function submitFailureResponse(failure: { reason: SubmitFailure; missing?: readonly (keyof typeof MISSING_MESSAGES)[] }): Response {
  switch (failure.reason) {
    case 'not_found':
      return recordNotFound();
    case 'invalid_transition':
      return jsonError(409, '這份點交紀錄已經送出了', 'invalid_transition');
    case 'incomplete':
      return jsonError(422, `還不能送出：${(failure.missing ?? []).map((m) => MISSING_MESSAGES[m]).join('、')}`, 'incomplete');
    case 'no_lessee':
      return jsonError(409, '案件沒有有效的承租人，沒有人能確認', 'no_lessee');
  }
}

export function supplementFailureResponse(reason: SupplementFailure): Response {
  switch (reason) {
    case 'not_found':
      return recordNotFound();
    case 'record_is_draft':
      return jsonError(409, '草稿不接受補充紀錄，請直接修改內容', 'record_is_draft');
    case 'too_many_photos':
      return jsonError(400, `補充紀錄最多 ${MAX_PHOTOS_PER_SUPPLEMENT} 張照片`, 'too_many_photos');
  }
}

export interface SupplementRequest {
  fields: { body?: unknown; stance?: unknown };
  uploads: PhotoUpload[];
}

/** 補充紀錄的請求：JSON（只有文字），或 multipart/form-data（文字加最多三張照片，欄位名 photo）。 */
export async function readSupplementRequest(request: NextRequest): Promise<{ ok: true; value: SupplementRequest } | { ok: false; response: Response }> {
  if (!(request.headers.get('content-type') ?? '').toLowerCase().startsWith('multipart/form-data')) {
    const json = await readJson(request);
    if (typeof json !== 'object' || json === null || Array.isArray(json)) return { ok: false, response: jsonError(400, '請求本文必須是物件') };
    const { body, stance } = json as Record<string, unknown>;
    return { ok: true, value: { fields: { body, stance }, uploads: [] } };
  }
  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return { ok: false, response: jsonError(400, '無法讀取上傳的表單') };
  }
  const files = form.getAll('photo').filter((v): v is File => typeof v !== 'string' && v.size > 0);
  if (files.length > MAX_PHOTOS_PER_SUPPLEMENT) return { ok: false, response: jsonError(400, `補充紀錄最多 ${MAX_PHOTOS_PER_SUPPLEMENT} 張照片`, 'too_many_photos') };
  const uploads: PhotoUpload[] = [];
  for (const file of files) {
    const read = await readPhotoUpload(file);
    if (!read.ok) return { ok: false, response: jsonError(read.error === 'too_large' ? 413 : 400, PHOTO_ERROR_MESSAGES[read.error]) };
    uploads.push(read.upload);
  }
  const body = form.get('body');
  const stance = form.get('stance');
  return { ok: true, value: { fields: { body: typeof body === 'string' ? body : undefined, stance: typeof stance === 'string' ? stance : undefined }, uploads } };
}

/** 照片檔的回應。內容類型由上傳時看檔頭決定（只有 JPEG 與 PNG），讀取時又核對過 SHA-256，所以可以 inline。 */
export function photoResponse(bytes: Uint8Array, file: Pick<PhotoFile, 'contentType'>): Response {
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': file.contentType,
      'Content-Disposition': 'inline',
      // 住戶的屋況照片，不讓共用快取留存，也不讓瀏覽器猜類型
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

export const PHOTO_UNAVAILABLE = () => jsonError(404, '照片暫時無法讀取');
