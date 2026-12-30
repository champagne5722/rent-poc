import type { NextRequest } from 'next/server';
import type { ActionId } from '../access';
import { authorize, checkAccess, Forbidden, forbiddenResponse, type AccessGrant } from '../authorize';
import { withCaseHandlerTx, withCaseMemberTx, type CaseMemberTx } from '../case-store';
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
import { RENEWAL_IN_PROGRESS_CODE, RENEWAL_IN_PROGRESS_MESSAGE } from '../case-store/renewal';
import type { DeemFailure, DemandNoticeFailure, MoveOutFailure } from './move-out';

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
  action: Extract<
    ActionId,
    'inspection.record' | 'inspection.read' | 'inspection.demand_notice' | 'inspection.deem_complete' | 'move_out.start' | 'move_out.cancel'
  >,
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
 * 發起與取消退租用的出租方路徑（#1786，ADR-0122 決議 5）：同 inHostOrgTx，另外接上換手之後的經手方。
 * 換手之後，案件的資料留在原來的組織，今天經手的是別的組織。經手方在自己的交易裡通過授權（授權看經手紀錄），
 * 但寫不進別的組織的案件。所以授權通過後先看案件放在哪個組織：是自己的就照 inHostOrgTx；
 * 不是就什麼都不寫，改走 withCaseHandlerTx：它確認這個組織今天是經手方、切到案件所在的組織、再授權一次。
 * handler 拿到的交易已經在案件所在的組織，稽核由資料庫記在經手方的鏈（決議 6）。
 * 前一手、沒有經手過的組織與不存在的案件，在第一個交易的授權就被拒絕，回應和 inHostOrgTx 相同。
 * 只給不寫檔案、不另外用呼叫者組織編號的動作用：handler 的 rc 是呼叫者的組織，不是案件所在的組織。
 */
export async function inHandlingOrgTx(
  action: Extract<ActionId, 'move_out.start' | 'move_out.cancel'>,
  caseId: string,
  handler: (tx: OrgTx, rc: Extract<RequestContext, { kind: 'org' }>, grant: AccessGrant) => Promise<Response>,
): Promise<Response> {
  const seen: { rc: Extract<RequestContext, { kind: 'org' }> | null; elsewhere: boolean } = { rc: null, elsewhere: false };
  const own = await inOrgTxAs(async (tx, rc) => {
    const grant = await authorize(tx, action, { type: 'case', id: caseId });
    if (grant.via !== 'host_org') return caseNotFound();
    const { rows } = await tx.query<{ org_id: string }>('SELECT org_id FROM org.cases WHERE id = $1', [caseId]);
    if (rows[0] && rows[0].org_id !== rc.orgId) {
      seen.rc = rc;
      seen.elsewhere = true;
      return caseNotFound();
    }
    return handler(tx, rc, grant);
  });
  const rc = seen.rc;
  if (!seen.elsewhere || rc === null) return own;
  try {
    return await withCaseHandlerTx(rc, { caseId, action }, (tx) => (tx.grant.via === 'host_org' ? handler(tx, rc, tx.grant) : Promise.resolve(caseNotFound())));
  } catch (error) {
    // 兩個交易之間又換手了：和案件不存在相同
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

/**
 * 讀取的 route 骨架。主辦組織的成員讀自己組織的資料（含草稿）。
 * 其他案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係看全部，承租人關係看不到草稿。
 * read 回 null 代表找不到，回 404。授權與讀取在不同的交易，不得巢狀。
 * withMeta 為 true 時，回應多 meta.canWrite：呼叫者現在能不能寫入點交（inspection.record，含案件狀態）。
 * 畫面靠它決定要不要顯示寫入的控制項。只有主辦組織的成員可能是 true，案件成員一律是 false。
 */
export async function readInspectionResponse(
  caseId: string,
  read: (tx: OrgTx, caseId: string, audience: InspectionAudience) => Promise<InspectionView[] | InspectionView | { id: string } | null>,
  options: { withMeta?: boolean } = {},
): Promise<Response> {
  const holder: { via: string | null } = { via: null };
  const first = await inOrgTxAs(async (tx) => {
    holder.via = (await authorize(tx, 'inspection.read', { type: 'case', id: caseId })).via;
    return jsonOk({ ok: true });
  });
  if (holder.via === null) return first;
  const respond = (value: Awaited<ReturnType<typeof read>>, canWrite: boolean) => {
    if (value === null) return recordNotFound();
    return jsonOk(options.withMeta ? { data: value, meta: { canWrite } } : { data: value });
  };
  if (holder.via === 'host_org') {
    return inHostOrgTx('inspection.read', caseId, async (tx) => {
      const value = await read(tx, caseId, 'lessor');
      const canWrite = options.withMeta ? (await checkAccess(tx, 'inspection.record', { type: 'case', id: caseId })).allowed : false;
      return respond(value, canWrite);
    });
  }
  const rc = await requestContext();
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'inspection.read' }, async (tx: CaseMemberTx) =>
      respond(await read(tx, tx.caseId, tx.relations.includes('lessor') ? 'lessor' : 'lessee'), false),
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

export function createFailureResponse(reason: CreateFailure, kind: 'move_in' | 'move_out' = 'move_in'): Response {
  const label = kind === 'move_out' ? '退租點交' : '入住點交';
  switch (reason) {
    case 'not_applicable':
      return jsonError(409, `委託管理案件沒有承租人，不適用${label}`, 'not_applicable');
    case 'wrong_state':
      return jsonError(409, '案件必須在生效中，才能建立入住點交', 'wrong_state');
    case 'not_in_move_out':
      return jsonError(409, '案件必須在退租中，才能建立退租點交。請先發起退租', 'not_in_move_out');
    case 'no_completed_contract':
      return jsonError(409, `合約尚未完成簽署，還不能建立${label}`, 'no_completed_contract');
    case 'already_exists':
      return jsonError(409, `這個案件已經有${label}了`, 'already_exists');
    case 'equipment_too_large':
      return jsonError(422, `合約的設備附件列數超過上限，不能建立${label}`, 'equipment_too_large');
  }
}

export function moveOutFailureResponse(reason: MoveOutFailure, action: 'start' | 'cancel'): Response {
  switch (reason) {
    case 'not_found':
      return caseNotFound();
    case 'not_applicable':
      return jsonError(409, '委託管理案件沒有退租', 'not_applicable');
    case 'wrong_state':
      return jsonError(409, action === 'start' ? '案件必須在生效中，才能發起退租' : '案件不在退租中，不能取消退租', 'wrong_state');
    case 'inspection_submitted':
      return jsonError(409, '退租點交已經確認完成，不能取消退租', 'inspection_submitted');
    case 'out_of_term':
      return jsonError(400, '終止日不得早於租期開始，也不得晚於租期結束', 'out_of_term');
    case 'early_termination_retired':
      return jsonError(
        422,
        '「提前終止」已經不能選。雙方談好提早結束時，選「雙方同意提前終止」（mutual_termination），填雙方同意的日期與終止日；租期到了，選「到期」（expiry）。一方通知要結束、雙方沒有談好的情況，目前還不能登記，不得用「雙方同意提前終止」代替。',
        'early_termination_retired',
      );
    case 'mutual_termination_not_available':
      return jsonError(422, '包租案件還不能登記「雙方同意提前終止」。請照原本的做法選「提前終止」，並說明是不是屋主提前終止。', 'mutual_termination_not_available');
    case 'agreed_on_in_future':
      return jsonError(400, '雙方同意的日期不得晚於今天', 'agreed_on_in_future');
    case 'terminated_by_required':
      return jsonError(400, '包租案件提前終止時，請說明是不是屋主提前終止', 'terminated_by_required');
    case 'known_on_required':
      return jsonError(400, '屋主提前終止包租時，請填知悉的日期', 'known_on_required');
    case 'known_on_in_future':
      return jsonError(400, '知悉的日期不得晚於今天', 'known_on_in_future');
    case 'renewal_in_progress':
      return jsonError(409, RENEWAL_IN_PROGRESS_MESSAGE, RENEWAL_IN_PROGRESS_CODE);
    case 'periods_cancelled':
      return jsonError(409, '終止日之後的應收期別已經取消，取消不能復原，所以不能取消退租', 'periods_cancelled');
  }
}

export function demandNoticeFailureResponse(reason: DemandNoticeFailure): Response {
  switch (reason) {
    case 'not_found':
      return recordNotFound();
    case 'not_move_out':
      return jsonError(409, '只有退租點交能記催告', 'not_move_out');
    case 'invalid_transition':
      return jsonError(409, '退租點交必須已經送出，而且承租人還沒有確認，才能記催告', 'invalid_transition');
    case 'noticed_in_future':
      return jsonError(422, '催告日不得晚於今天', 'noticed_in_future');
    case 'deadline_not_in_future':
      return jsonError(422, '所定期限必須在今天之後。期限已過就不能再記這一筆催告', 'deadline_not_in_future');
  }
}

export function deemFailureResponse(failure: { reason: DeemFailure; deadlineOn?: string }): Response {
  switch (failure.reason) {
    case 'not_found':
      return recordNotFound();
    case 'not_move_out':
      return jsonError(409, '只有退租點交能標記視為完成', 'not_move_out');
    case 'invalid_transition':
      return jsonError(409, '退租點交必須已經送出，而且承租人還沒有確認，才能標記視為完成', 'invalid_transition');
    case 'no_demand_notice':
      return jsonError(409, '還沒有催告，不能標記視為完成', 'no_demand_notice');
    case 'deadline_not_passed':
      return jsonError(409, `催告的所定期限（${failure.deadlineOn ?? ''}）還沒屆至，期限過了之後才能標記視為完成`, 'deadline_not_passed');
    case 'already_confirmed':
      return jsonError(409, '全部承租人已經確認，不需要標記視為完成', 'already_confirmed');
    case 'case_not_in_move_out':
      return jsonError(409, '案件已經不在退租中，不能標記視為完成', 'case_not_in_move_out');
  }
}

export function draftFailureResponse(reason: DraftFailure | PhotoFailure): Response {
  switch (reason) {
    case 'not_found':
      return recordNotFound();
    case 'immutable_use_supplement':
      return jsonError(409, '已送出的點交紀錄不能修改，請新增補充紀錄', 'immutable_use_supplement');
    case 'current_not_allowed':
      return jsonError(400, '入住點交沒有現在的動產', 'current_not_allowed');
    case 'current_unavailable':
      return jsonError(409, '選的動產不在這個租賃單位，或已不再使用', 'current_unavailable');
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
    case 'current_unavailable':
      return jsonError(409, '有設備在存檔之後已汰換、搬走或不再使用，請重新選現在的設備', 'current_unavailable');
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
