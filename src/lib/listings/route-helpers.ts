// 刊登 route 共用的檢查（#760）。
import { jsonError } from '../http';
import { LISTER_NOT_ALLOWED_MESSAGE } from './display';
import { canCreateCase } from '../ownership/gate';
import { getOwnershipGate } from '../ownership/repository';
import type { OrgTx } from '../pg/with-tx';
import type { OrgKind } from '../request-context';
import type { Property } from '../types';

/** 格式錯誤、別的組織的、不存在的刊登，回應逐位元相同（ADR-0028）。 */
export const listingNotFound = () => jsonError(404, '刊登不存在');

export const LISTER_NOT_ALLOWED_CODE = 'lister_not_allowed';
export const LOCATION_MISSING_CODE = 'location_missing';
export const PROPERTY_NOT_VERIFIED_FOR_LISTING_CODE = 'property_not_verified';

/**
 * 這個組織能不能刊登這個物件。Phase 1 正流程只開放屋主的組織刊登自己的物件（條例第 13 條第 1 項，ADR-0101 決議 3 第一列）。
 * 業者經申請看得到的物件（source 不是 null）不能刊登。物件必須已通過所有權核對（ADR-0101 決議 2）。
 */
export async function listingBlocked(tx: OrgTx, orgKind: OrgKind, property: Property): Promise<Response | null> {
  if (orgKind !== 'owner' || property.source !== null) {
    return jsonError(409, LISTER_NOT_ALLOWED_MESSAGE, LISTER_NOT_ALLOWED_CODE);
  }
  if (property.archived_at) return jsonError(409, '物件已封存，不能刊登');
  if (!canCreateCase(await getOwnershipGate(tx, property.rental_unit_id))) {
    return jsonError(409, '物件的所有權通過核對後才能刊登', PROPERTY_NOT_VERIFIED_FOR_LISTING_CODE);
  }
  return null;
}
