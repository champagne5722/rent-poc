// 刊登 route 共用的檢查（#760）。
import { jsonError } from '../http';
import type { ListingEligibility } from '../case-model';
import { NO_LISTING_RIGHT_MESSAGE } from './display';
import { loadListingEligibility } from './eligibility';
import type { OrgTx } from '../pg/with-tx';
import type { Property } from '../types';

/** 格式錯誤、別的組織的、不存在的刊登，回應逐位元相同（ADR-0028）。 */
export const listingNotFound = () => jsonError(404, '刊登不存在');

export const LISTER_NOT_ALLOWED_CODE = 'lister_not_allowed';
export const LOCATION_MISSING_CODE = 'location_missing';
export const PROPERTY_NOT_VERIFIED_FOR_LISTING_CODE = 'property_not_verified';

const BLOCKED: Record<Extract<ListingEligibility, { eligible: false }>['reason'], { message: string; code?: string }> = {
  no_listing_right: { message: NO_LISTING_RIGHT_MESSAGE, code: LISTER_NOT_ALLOWED_CODE },
  archived: { message: '物件已封存，不能刊登' },
  property_not_verified: { message: '物件的所有權通過核對後才能刊登', code: PROPERTY_NOT_VERIFIED_FOR_LISTING_CODE },
  unit_leased: { message: '這個租賃單位有簽署中或生效中的租約，不能刊登', code: 'unit_leased' },
};

/**
 * 這個組織能不能刊登這個物件（ADR-0101 決議 2、3，ADR-0106 決議 6）。不能時回 409。
 * 建立與修改草稿時，單位已出租不擋：刊登送簽時就自動下架了，內容得先改好，發布時再檢查。
 */
export async function listingRight(
  tx: OrgTx,
  property: Property,
  step: 'edit' | 'publish',
  now: Date = new Date(),
): Promise<{ ok: true; eligibility: Extract<ListingEligibility, { eligible: true }> | null } | { ok: false; response: Response }> {
  const eligibility = await loadListingEligibility(tx, property, now);
  if (eligibility.eligible) return { ok: true, eligibility };
  if (step === 'edit' && eligibility.reason === 'unit_leased') return { ok: true, eligibility: null };
  const { message, code } = BLOCKED[eligibility.reason];
  return { ok: false, response: jsonError(409, message, code) };
}
