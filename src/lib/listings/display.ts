// 刊登區塊的畫面文字與請求（#763，ADR-0101）。物件詳情的刊登區塊用。
// 被擋下的原因（Phase 1 只開放屋主、物件未核對、地址讀不到、禁用字串）由 API 回傳，畫面顯示 API 的訊息。
import { callApi, type ApiCallResult } from '../api-call';
import type { Listing, UnlistReason } from './repository';

export const LISTING_TEXT = {
  cardTitle: '刊登',
  empty: '這個物件還沒有刊登。建立刊登後，發布才會出現在前台租屋頁。',
  emptyReadOnly: '這個物件沒有刊登，目前的狀態也不能建立刊登。',
  createButton: '建立刊登',
  editButton: '修改',
  publishButton: '發布',
  unlistButton: '下架',
  unlistConfirm: { title: '確定下架這筆刊登？', description: '下架後前台租屋頁不再顯示，已收到的詢問不受影響。之後得再發布。', ok: '下架', cancel: '取消' },
  drawerTitleCreate: '建立刊登',
  drawerTitleEdit: '修改刊登',
  save: '儲存',
  cancel: '取消',
  published: '已發布',
  unlisted: '已下架',
  saved: '已儲存',
} as const;

export const UNLIST_REASON_LABEL: Record<UnlistReason, string> = {
  manual: '刊登者手動下架',
  case_signing: '合約送簽，自動下架',
};

/** 刊登的下架原因文字。沒有原因（草稿、刊登中）時回 null。 */
export function unlistReasonText(listing: Pick<Listing, 'status' | 'unlisted_reason'>): string | null {
  if (listing.status !== 'unlisted' || !listing.unlisted_reason) return null;
  return UNLIST_REASON_LABEL[listing.unlisted_reason];
}

/** 這筆刊登現在能做哪些動作。草稿與已下架能發布，刊登中能下架，三種狀態都能修改。 */
export function listingActions(status: Listing['status']): { publish: boolean; unlist: boolean; edit: boolean } {
  return { publish: status !== 'published', unlist: status === 'published', edit: true };
}

export interface ListingFormValues {
  title?: string;
  description?: string;
  rent?: number | null;
  deposit?: number | null;
  management_fee?: number | null;
  available_from?: string | null;
  building_age?: number | null;
  legal_use?: string | null;
}

/** 表單值轉成 API 的請求本文。空字串與未填的數字送 null 或 0，檢查交給伺服端。 */
export function listingBody(values: ListingFormValues): Record<string, unknown> {
  return {
    title: values.title ?? '',
    description: values.description ?? '',
    rent: values.rent ?? null,
    deposit: values.deposit ?? null,
    management_fee: values.management_fee ?? 0,
    available_from: values.available_from ? values.available_from : null,
    building_age: values.building_age ?? null,
    legal_use: values.legal_use ? values.legal_use : null,
  };
}

/** 修改表單的初始值。 */
export function listingFormInitial(listing: Listing | null): ListingFormValues {
  if (!listing) return { management_fee: 0 };
  return {
    title: listing.title,
    description: listing.description,
    rent: listing.rent,
    deposit: listing.deposit,
    management_fee: listing.management_fee,
    available_from: listing.available_from,
    building_age: listing.building_age,
    legal_use: listing.legal_use,
  };
}

export const createListingRequest = (propertyId: string, values: ListingFormValues, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/properties/${propertyId}/listing`, { method: 'POST', body: listingBody(values) }, '建立刊登失敗', fetcher);

export const updateListingRequest = (id: string, values: ListingFormValues, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/listings/${id}`, { method: 'PUT', body: listingBody(values) }, '修改刊登失敗', fetcher);

export const publishListingRequest = (id: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/listings/${id}/publish`, { method: 'POST' }, '發布失敗', fetcher);

export const unlistListingRequest = (id: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/listings/${id}/unlist`, { method: 'POST' }, '下架失敗', fetcher);
