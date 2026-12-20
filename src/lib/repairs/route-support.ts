import type { ActionId } from '../access';
import { authorize, checkAccess, Forbidden, forbiddenResponse, type AccessGrant } from '../authorize';
import { withCaseMemberTx, type CaseMemberTx } from '../case-store';
import { caseNotFound } from '../case-store/route';
import { requestContext } from '../current-request-context';
import { jsonError, jsonOk } from '../http';
import { inOrgTxAs } from '../org-route';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { Unauthenticated, type RequestContext } from '../request-context';
import { toTenantRepairView } from '../tenant/views';
import { MAX_PHOTOS_PER_REPAIR } from './content';
import { canOwnerHandleRepairs, listAnnexRows, type CreateFailure, type ForwardFailure, type PhotoFailure, type TransitionFailure, type UpdateFailure } from './repository';
import type { RepairAudience, RepairListMeta, RepairView } from './types';

// 修繕 route 共用的小工具（MIL-133）。主辦組織的 route 在主辦組織的脈絡內寫入。
// 承租人報修的 route（MIL-141）在 /api/tenant 底下走 withCaseMemberTx，這個模組不含它。

export const repairNotFound = () => jsonError(404, '修繕紀錄不存在');

export type RepairRouteCtx = { params: Promise<{ id: string; repairId: string }> };
export type RepairPhotoRouteCtx = { params: Promise<{ id: string; repairId: string; photoId: string }> };

/** 路徑上的 ID。任何一個格式不是 ULID 回 null，呼叫端回案件不存在，與不存在的 ID 同一個回應（P0-02 AC1）。 */
export async function idsOf(params: Promise<{ id: string; repairId?: string; photoId?: string }>): Promise<{ caseId: string; repairId: string; photoId: string } | null> {
  const { id, repairId = '', photoId = '' } = await params;
  if (!isUlid(id)) return null;
  if (repairId !== '' && !isUlid(repairId)) return null;
  if (photoId !== '' && !isUlid(photoId)) return null;
  return { caseId: id, repairId, photoId };
}

/**
 * 主辦組織的路徑：權限通過，而且是主辦組織的成員（grant.via 是 host_org）。
 * 以案件成員身分（別的組織的屋主）通過動作表也不放行寫入：交易的組織脈絡不是案件的組織，寫不進去，回應與沒有權限相同。
 * 代管案件的業者要委託範圍含修繕才能通過 repair.manage（MIL-212 資料段二），沒有生效中的委託或範圍不含時 authorize() 拒絕。
 * handler 的第三個參數是 grant：代操作時 grant.onBehalf 為真，必須寫進稽核事件。
 */
export async function inHostOrgTx(
  action: Extract<ActionId, 'repair.manage' | 'repair.read' | 'repair.forward'>,
  caseId: string,
  handler: (tx: OrgTx, rc: Extract<RequestContext, { kind: 'org' }>, grant: AccessGrant) => Promise<Response>,
): Promise<Response> {
  return inOrgTxAs(async (tx, rc) => {
    const grant = await authorize(tx, action, { type: 'case', id: caseId });
    if (grant.via !== 'host_org') return caseNotFound();
    return handler(tx, rc, grant);
  });
}

function isRepairView(value: object): value is RepairView {
  return 'record' in value && 'photos' in value;
}

/** 承租人讀到的修繕 view 轉成白名單形狀。陣列與單筆都處理，其他形狀（例如 { id }）原樣回傳。 */
function toLesseeBody<T extends RepairView[] | RepairView | { id: string }>(value: T, viewerPartyId: string): unknown {
  if (Array.isArray(value)) return value.map((v) => toTenantRepairView(v, viewerPartyId));
  return isRepairView(value) ? toTenantRepairView(value, viewerPartyId) : value;
}

/**
 * 讀取的 route 骨架。主辦組織的成員讀自己組織的資料（含內部備註）。
 * 其他案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係讀紀錄，不含內部備註（內部備註只給主辦組織），
 * 承租人關係讀不到內部備註，也讀不到費用、付款方、墊付人、償還方式與日期（付款方或墊付人是承租人時例外）。濾的動作在伺服端的 repository。
 * 承租人關係的回應再經 toTenantRepairView（MIL-141）：與 /api/tenant 的 route 同一個形狀，沒有別人的 party ID 與 internalNotes 欄位。
 * read 回 null 代表找不到，回 404。授權與讀取在不同的交易，不得巢狀。
 *
 * list 為真時（GET 列表），回應多兩個欄位：
 * - annexRows：合約凍結的設備附件列，登錄修繕時選「對應設備」用。
 * - meta：{ canManage, canForward, canOwnerHandle }。前兩個用 checkAccess 算，只有主辦組織的成員可能是 true，與寫入 route 的判斷一致。
 *   canOwnerHandle 只有案件的出租人（屋主）可能是 true：委託有效而且範圍不含修繕（#1080）。
 */
export async function readRepairResponse(
  caseId: string,
  read: (tx: OrgTx, caseId: string, audience: RepairAudience) => Promise<RepairView[] | RepairView | { id: string } | null>,
  options: { list?: boolean } = {},
): Promise<Response> {
  const holder: { via: string | null; meta: RepairListMeta } = { via: null, meta: { canManage: false, canForward: false, canOwnerHandle: false } };
  const first = await inOrgTxAs(async (tx) => {
    holder.via = (await authorize(tx, 'repair.read', { type: 'case', id: caseId })).via;
    if (options.list && holder.via === 'host_org') {
      const manage = await checkAccess(tx, 'repair.manage', { type: 'case', id: caseId });
      const forward = await checkAccess(tx, 'repair.forward', { type: 'case', id: caseId });
      holder.meta = {
        canManage: manage.allowed && manage.grant.via === 'host_org',
        canForward: forward.allowed && forward.grant.via === 'host_org',
        canOwnerHandle: false,
      };
    }
    return jsonOk({ ok: true });
  });
  if (holder.via === null) return first;
  const respond = async (tx: OrgTx, id: string, audience: RepairAudience, viewerPartyId?: string) => {
    const raw = await read(tx, id, audience);
    if (raw === null) return repairNotFound();
    // 承租人讀到的回應一律經白名單 mapper：沒有別人的 party ID，與承租人端的 route 同一個形狀（MIL-141）
    const value = audience === 'lessee' && viewerPartyId !== undefined ? toLesseeBody(raw, viewerPartyId) : raw;
    if (!options.list) return jsonOk({ data: value });
    return jsonOk({ data: value, annexRows: await listAnnexRows(tx, id), meta: holder.meta });
  };
  if (holder.via === 'host_org') {
    return inHostOrgTx('repair.read', caseId, (tx) => respond(tx, caseId, 'lessor'));
  }
  const rc = await requestContext();
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await withCaseMemberTx(rc, { caseId, action: 'repair.read' }, async (tx: CaseMemberTx) => {
      // 屋主能不能處理由委託範圍決定，伺服端算好交給畫面（#1080）。承租人關係一律是 false
      if (options.list) holder.meta = { ...holder.meta, canOwnerHandle: await canOwnerHandleRepairs(tx) };
      return respond(tx, tx.caseId, tx.relations.includes('lessor') ? 'lessor_external' : 'lessee', rc.partyId);
    });
  } catch (error) {
    // 不是成員、被動作表拒絕與案件不存在是同一個回應
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}

export function createFailureResponse(reason: CreateFailure | ForwardFailure): Response {
  switch (reason) {
    case 'not_applicable':
      return jsonError(409, '委託管理案件沒有承租人，不適用修繕紀錄', 'not_applicable');
    case 'no_completed_contract':
      return jsonError(409, '合約尚未完成簽署，不能連結設備附件的列', 'no_completed_contract');
    case 'unknown_annex_row':
      return jsonError(400, '設備附件沒有這一列，annexRowNo 必須是合約設備附件的列序號', 'unknown_annex_row');
    case 'unknown_reporter':
      return jsonError(400, '報修人必須是案件目前有效的承租人或共同承租人', 'unknown_reporter');
    case 'unknown_related':
      return jsonError(400, 'relatedRecordId 必須是同一個案件的修繕紀錄', 'unknown_related');
    case 'too_many_photos':
      return jsonError(400, `修繕紀錄最多 ${MAX_PHOTOS_PER_REPAIR} 張照片`, 'too_many_photos');
  }
}

export function updateFailureResponse(failure: { reason: UpdateFailure; message?: string }): Response {
  switch (failure.reason) {
    case 'not_found':
      return repairNotFound();
    case 'not_a_repair':
      return jsonError(409, '「已轉知屋主」的紀錄寫入後不得修改', 'not_a_repair');
    case 'immutable':
      return jsonError(409, '已完成或已取消的修繕紀錄不得修改', 'immutable');
    case 'inconsistent_dates':
      return jsonError(422, failure.message ?? '日期互相矛盾', 'inconsistent_dates');
  }
}

export function transitionFailureResponse(reason: TransitionFailure): Response {
  switch (reason) {
    case 'not_found':
      return repairNotFound();
    case 'not_a_repair':
      return jsonError(409, '「已轉知屋主」的紀錄不能改狀態', 'not_a_repair');
    case 'invalid_transition':
      return jsonError(409, '修繕狀態只能往前：已報修、處理中、已完成。未完成的紀錄得取消', 'invalid_transition');
    case 'cost_required':
      return jsonError(422, '完成時必須填費用，費用得為 0', 'cost_required');
    case 'invalid_cost':
      return jsonError(422, '費用必須是 0 以上的整數新台幣元', 'invalid_cost');
    case 'payer_required':
      return jsonError(422, '完成時必須填付款方', 'payer_required');
    case 'invalid_payer':
      return jsonError(422, '付款方必須是出租人、屋主、承租人或其他', 'invalid_payer');
    case 'completed_before_reported':
      return jsonError(422, '完成日不得早於報修日', 'completed_before_reported');
  }
}

export function photoFailureResponse(reason: PhotoFailure): Response {
  switch (reason) {
    case 'not_found':
      return repairNotFound();
    case 'not_a_repair':
      return jsonError(409, '「已轉知屋主」的紀錄沒有照片', 'not_a_repair');
    case 'immutable':
      return jsonError(409, '已完成或已取消的修繕紀錄不得新增照片', 'immutable');
    case 'too_many':
      return jsonError(409, '照片張數已達上限', 'too_many');
  }
}

/** 照片檔的回應。內容類型由上傳時看檔頭決定（只有 JPEG 與 PNG），讀取時又核對過 SHA-256，所以可以 inline。 */
export function photoResponse(bytes: Uint8Array, file: { contentType: string }): Response {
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

/**
 * 屋主處理修繕的 route 骨架（#1080）。屋主在自己的組織（或 party 脈絡），案件在代管業者的組織，所以經 withCaseMemberTx（動作 repair.manage）。
 * 順序：先確認屋主能處理（出租人、委託有效而且範圍不含修繕），再讀請求本文，最後才寫。
 * 不能處理、不是成員、案件不存在、營運者脈絡，一律是與案件不存在逐位元相同的 404，不論請求本文對不對。
 * 檢查與寫入是兩個交易：寫入的方法在交易內再檢查一次，兩次之間委託被終止時寫入被拒。
 */
export async function inOwnerCaseTx(
  caseId: string,
  handler: (rc: Extract<RequestContext, { kind: 'org' | 'party' }>, target: { caseId: string; action: 'repair.manage' }) => Promise<Response>,
): Promise<Response> {
  let rc: RequestContext;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await handler(rc, { caseId, action: 'repair.manage' });
  } catch (error) {
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}
