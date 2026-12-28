import type { NextRequest } from 'next/server';
import type { ActionId } from '../access';
import { authorize, bindAccessContext, checkAccess, Forbidden, forbiddenResponse, type AccessGrant } from '../authorize';
import { getCase, withCaseMemberTx, type CaseMemberTx } from '../case-store';
import { caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { jsonError, jsonOk, readJson } from '../http';
import { PHOTO_ERROR_MESSAGES, readPhotoUpload, type PhotoUpload } from '../file-store';
import { dispatchNotificationEmail, type NotifyReceipt } from '../notifications';
import { inOrgTxAs } from '../org-route';
import { withTx } from '../pg/database';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { OrgContextRequired, toDbContext, Unauthenticated, type RequestContext } from '../request-context';
import { sendingResponseOf } from '../contract-sending';
import { lessorConductsHandover } from './lessor-path';
import { MAX_PHOTOS_PER_SUPPLEMENT, MISSING_MESSAGES } from './content';
import type { InspectionAudience, InspectionView } from './types';
import type { CreateFailure, DraftFailure, PhotoFailure, PhotoFile, SubmitFailure, SupplementFailure } from './repository';
import { RENEWAL_IN_PROGRESS_CODE, RENEWAL_IN_PROGRESS_MESSAGE } from '../case-store/renewal';
import { EXPIRY_MOVE_OUT_LEAD_DAYS } from './end-reason';
import type { DeemFailure, DemandNoticeFailure, MoveOutFailure, MoveOutFailureDetail } from './move-out';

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

/** 出租方寫入的人：主辦組織的成員，或代管案件自己做點交的屋主。orgId 是案件所在的組織。 */
export interface LessorSideActor {
  partyId: string;
  orgId: string;
  via: 'host_org' | 'lessor';
}

/** 屋主現在是組織的唯讀角色時，動作表不讓他寫入（decideAccess 的 viewer_read_only），讀取端用同一個判斷。 */
export const memberCanWrite = (rc: RequestContext): boolean => !(rc.kind === 'org' && rc.role === 'viewer');

/**
 * 出租方路徑，含代管案件的屋主（#1603）：建立、填寫與送出點交、記催告、標記視為完成、發起與取消退租用這個。
 * - 主辦組織的成員：和 inHostOrgTx 相同，在自己的組織交易內寫入。
 * - 代管租賃案件的屋主，而且業者不能代辦點交（lessorConductsHandover）：走 withCaseMemberTx，寫入案件所在的組織。
 *   業者能代辦時回 409 handler_records，由業者做；業者的委託範圍不因此改變。
 * - 其他人（別種案件的案件成員、承租人、別的組織）：和以前相同，回應與案件不存在相同；沒有組織脈絡的回 403。
 * 照片、補充紀錄與現場確認仍只開給主辦組織（inHostOrgTx）：屋主送出點交不需要它們。
 */
export async function inLessorSideTx(
  action: Extract<ActionId, 'inspection.record' | 'inspection.demand_notice' | 'inspection.deem_complete' | 'move_out.start' | 'move_out.cancel'>,
  caseId: string,
  handler: (tx: OrgTx, actor: LessorSideActor) => Promise<Response>,
): Promise<Response> {
  let rc: RequestContext;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  const noOrgContext = () => jsonError(403, new OrgContextRequired().message);
  if (rc.kind === 'operator') return noOrgContext();
  const member = rc;

  if (member.kind === 'org') {
    const org = member;
    try {
      const first = await withTx(toDbContext(org), async (tx) => {
        bindAccessContext(tx, org);
        const grant = await authorize(tx, action, { type: 'case', id: caseId });
        return grant.via === 'host_org' ? handler(tx, { partyId: org.partyId, orgId: org.orgId, via: 'host_org' }) : null;
      });
      if (first) return first;
    } catch (error) {
      if (error instanceof Forbidden) return forbiddenResponse(error);
      const sending = sendingResponseOf(error);
      if (sending) return sending;
      throw error;
    }
  }

  try {
    return await withCaseMemberTx(member, { caseId, action }, async (tx: CaseMemberTx) => {
      const kase = await getCase(tx, tx.caseId);
      // 只有代管租賃案件的屋主有這條路。別種案件的出租人是主辦組織自己的人，不從這裡寫
      if (!tx.relations.includes('lessor') || kase?.caseKind !== 'lease' || kase.businessType !== 'managed') return member.kind === 'org' ? caseNotFound() : noOrgContext();
      if (!(await lessorConductsHandover(tx, tx.caseId))) return jsonError(409, '業者的委託範圍含點交，點交與退租由業者處理', 'handler_records');
      return handler(tx, { partyId: member.partyId, orgId: tx.orgId, via: 'lessor' });
    });
  } catch (error) {
    // 不是成員、被動作表拒絕與案件不存在是同一個回應；沒有組織脈絡的人和以前一樣是 403
    if (error instanceof Forbidden) return member.kind === 'org' ? forbiddenResponse(error) : noOrgContext();
    throw error;
  }
}

/**
 * 讀取的 route 骨架。主辦組織的成員讀自己組織的資料（含草稿）。
 * 其他案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係看全部，承租人關係看不到草稿。
 * read 回 null 代表找不到，回 404。授權與讀取在不同的交易，不得巢狀。
 * withMeta 為 true 時，回應多 meta.canWrite：呼叫者現在能不能寫入點交（inspection.record，含案件狀態）。
 * 畫面靠它決定要不要顯示寫入的控制項。主辦組織的成員照動作表；案件成員只有代管案件自己做點交的屋主是 true（#1603，和 inLessorSideTx 同一個判斷）。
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
    return await withCaseMemberTx(rc, { caseId, action: 'inspection.read' }, async (tx: CaseMemberTx) => {
      const lessor = tx.relations.includes('lessor');
      const canWrite = options.withMeta === true && lessor && memberCanWrite(rc) && (await lessorCanWriteNow(tx));
      return respond(await read(tx, tx.caseId, lessor ? 'lessor' : 'lessee'), canWrite);
    });
  } catch (error) {
    // 不是成員、被動作表拒絕與案件不存在是同一個回應
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

/** 屋主現在能不能寫入點交：案件在生效中或退租中（inspection.record 的狀態），而且點交由屋主自己做。 */
async function lessorCanWriteNow(tx: CaseMemberTx): Promise<boolean> {
  const kase = await getCase(tx, tx.caseId);
  return (kase?.state === 'active' || kase?.state === 'move_out') && (await lessorConductsHandover(tx, tx.caseId));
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

/** 一方通知終止與雙方同意各自該怎麼做。現有畫面送舊的「提前終止」時回這一段，使用者照著做就能繼續。 */
export const EARLY_TERMINATION_GUIDE =
  '提前終止分兩種，請改用對應的做法。' +
  '一方通知終止（依契約或依法）：請登記終止通知，要有依據、送達日與送達的證明，系統會算出最早的終止日；送達後案件自動進退租中。' +
  '雙方同意提前終止：結束原因請選「雙方同意提前終止」，並填雙方同意的日期';

export function moveOutFailureResponse(reason: MoveOutFailure, action: 'start' | 'cancel', detail: MoveOutFailureDetail = {}): Response {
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
    case 'end_reason_required':
      return jsonError(400, '請選結束原因：租期到期，或雙方同意提前終止。一方通知終止時，請改登記終止通知（要有依據、送達日與送達的證明）', 'end_reason_required');
    case 'termination_notice_required':
      return jsonError(422, EARLY_TERMINATION_GUIDE, 'termination_notice_required');
    case 'term_not_ending':
      return jsonError(
        409,
        `租期迄日是 ${detail.termEnd ?? ''}，到期前 ${EXPIRY_MOVE_OUT_LEAD_DAYS} 天起才能以租期到期發起退租。要在到期前結束時：一方通知終止請登記終止通知，雙方同意請選「雙方同意提前終止」`,
        { extra: { code: 'term_not_ending', ...(detail.termEnd ? { termEnd: detail.termEnd } : {}) } },
      );
    case 'agreed_on_in_future':
      return jsonError(400, '雙方同意的日期不得晚於今天', 'agreed_on_in_future');
    case 'termination_notice_exists':
      return jsonError(
        409,
        `這件案件已經有終止通知，終止日是 ${detail.terminationDate ?? ''}，退租照通知進行，不能再改成雙方同意提前終止。通知記錯時請更正那一筆通知`,
        { extra: { code: 'termination_notice_exists', ...(detail.terminationDate ? { terminationDate: detail.terminationDate } : {}) } },
      );
    case 'not_moved_in':
      return jsonError(
        409,
        '終止通知已經送達，但這件案件還沒有入住點交的紀錄。請先完成入住點交，案件就會進退租中。承租人其實已經入住、只是沒有紀錄時，租期開始之後由經手方聲明承租人已經入住，再發起一次',
        'not_moved_in',
      );
    case 'termination_before_term_start':
      return jsonError(409, '終止通知的終止日早於起租日，這份租約不會起租，不走退租。起租前的結束另有流程，還沒有開放', 'termination_before_term_start');
    case 'renewal_in_progress':
      return jsonError(409, RENEWAL_IN_PROGRESS_MESSAGE, RENEWAL_IN_PROGRESS_CODE);
    case 'termination_notice_served':
      return jsonError(409, '終止通知已經送達，不能單方取消退租', 'termination_notice_served');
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
