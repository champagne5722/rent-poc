import type { ActionId } from '../access';
import { authorize } from '../authorize';
import { jsonError, jsonOk } from '../http';
import { REQUEST_NOT_FOUND_MESSAGE } from '../mandate-requests/messages';
import { getOwnerRequest } from '../mandate-requests/owner-repository';
import { inOrgTxAs } from '../org-route';
import { isUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { listRequestConsents } from './repository';

// 屋主為業者主辦的申請補同意書的 route 共用的檢查（MIL-227 資料段二丙）。
// 路徑：/api/mandate-requests/[id]/units/[unitId]/co-owner-consents/...。[id] 是申請 ID，[unitId] 是租賃單位 ID。
// 不洩漏：格式錯誤的 ID、不存在的申請、別的屋主組織的申請、不含這個單位的申請、業者與其他種類組織的呼叫，
// 回應逐位元相同（404 與固定訊息）。權限（角色）在查申請之前檢查，與申請存不存在無關。

export type RequestConsentCtx = { params: Promise<{ id: string; unitId: string }> };
export type RequestConsentItemCtx = { params: Promise<{ id: string; unitId: string; consentId: string }> };

export const requestConsentNotFound = (): Response => jsonError(404, REQUEST_NOT_FOUND_MESSAGE);

/** 路徑上的 ID 都是 ULID 格式。不是就回 404，不進資料庫。 */
export const validRequestConsentIds = (ids: { id: string; unitId: string; consentId?: string }): boolean =>
  isUlid(ids.id) && isUlid(ids.unitId) && (ids.consentId === undefined || isUlid(ids.consentId));

/**
 * 呼叫者是屋主組織，申請是這個組織的而且含這個租賃單位，有 consentId 時同意書是這個目標的。
 * 只有屋主組織能呼叫申請讀取函式（業者與其他種類組織會被資料庫函式拒絕），所以先看組織種類。
 */
export async function requestConsentTargetExists(
  tx: OrgTx,
  orgKind: string,
  ids: { requestId: string; unitId: string; consentId?: string },
): Promise<boolean> {
  if (orgKind !== 'owner') return false;
  const request = await getOwnerRequest(tx, ids.requestId, new Date());
  if (!request || !request.unit_ids.includes(ids.unitId)) return false;
  if (ids.consentId === undefined) return true;
  return (await listRequestConsents(tx, ids.requestId, ids.unitId)).some((c) => c.id === ids.consentId);
}

export type RequestConsentGuard = { ok: true; actor: { orgId: string; partyId: string } } | { ok: false; response: Response };

/**
 * 先過權限，再確認目標存在，之後才讀檔案或開別的交易。權限不足回 403，目標不存在回同一個 404。
 * 給上傳、撤下與讀原檔用：它們在交易外寫檔或讀檔，不能把整個流程塞進同一個交易。
 */
export async function guardRequestConsent(
  action: ActionId,
  ids: { requestId: string; unitId: string; consentId?: string },
): Promise<RequestConsentGuard> {
  let actor: { orgId: string; partyId: string } | undefined;
  const response = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, action, { type: 'org' });
    if (!(await requestConsentTargetExists(tx, rc.orgKind, ids))) return requestConsentNotFound();
    actor = { orgId: rc.orgId, partyId: rc.partyId };
    return jsonOk(null);
  });
  return actor ? { ok: true, actor } : { ok: false, response };
}
