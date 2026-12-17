// 刊登區塊的畫面文字與請求（#763，ADR-0101）。物件詳情的刊登區塊用。
// 被擋下的原因（Phase 1 只開放屋主、物件未核對、地址讀不到、禁用字串）由 API 回傳，畫面顯示 API 的訊息。
import { callApi, type ApiCallResult } from '../api-call';
import type { OrgKind } from '../request-context';
import type { MarkedLocation } from './input';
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
  location: {
    label: '位置',
    extra: '前台只顯示大概位置，不顯示門牌。',
    hint: '還沒有標位置。在地圖上點一下租屋的位置。',
    marked: '已標位置。再點一次地圖能改位置。',
    suggested: '虛線圓圈是物件資料的座標，只是建議。確認後按「使用這個位置」，或在地圖上另外點選。',
    useSuggestion: '使用這個位置',
    useCenter: '標在地圖中心',
    zoomIn: '放大地圖',
    zoomOut: '縮小地圖',
    loading: '地圖載入中',
    failed: '地圖暫時無法顯示，這次不能標位置。其他欄位照常能儲存。',
    missing: '還沒有標位置。',
    retry: '重新載入地圖',
    summaryMarked: '已標位置',
    summaryMissing: '還沒有標位置',
    notOnMap: '這筆刊登還沒有標位置，不會出現在地圖上。',
    needBeforePublish: '這筆刊登還沒有標位置，標好位置後才能發布。',
  },
} as const;

export const UNLIST_REASON_LABEL: Record<UnlistReason, string> = {
  manual: '刊登者手動下架',
  case_signing: '合約送簽，自動下架',
  property_changed: '物件地址讀不到縣市與鄉鎮市區，自動下架',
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
  location?: MarkedLocation | null;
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
    marked_lat: values.location?.lat ?? null,
    marked_lng: values.location?.lng ?? null,
  };
}

/** 刊登標好的位置。沒有標時是 null。 */
export function markedLocationOf(listing: Pick<Listing, 'marked_lat' | 'marked_lng'>): MarkedLocation | null {
  return listing.marked_lat === null || listing.marked_lng === null ? null : { lat: listing.marked_lat, lng: listing.marked_lng };
}

/** 沒有標位置時的提醒：刊登中寫不會出現在地圖上，其他狀態寫標好才能發布。標好了就不提醒。 */
export function locationReminder(listing: Pick<Listing, 'status' | 'marked_lat' | 'marked_lng'>): string | null {
  if (markedLocationOf(listing)) return null;
  return listing.status === 'published' ? LISTING_TEXT.location.notOnMap : LISTING_TEXT.location.needBeforePublish;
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
    location: markedLocationOf(listing),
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

/** 組織不能刊登時的原因。route 與畫面共用同一句（ADR-0101 決議 3 第一列）。 */
export const LISTER_NOT_ALLOWED_MESSAGE = 'Phase 1 只開放屋主刊登自己的物件';

/** 業者經申請持有的物件不能刊登。不寫「屋主」，業者的物件頁不顯示委託人的身分。 */
export const SOURCED_PROPERTY_BLOCKED_MESSAGE = '這個物件是經申請持有的，Phase 1 不能刊登';

/**
 * 這個組織與物件在畫面上就能判斷不能刊登的原因，能刊登時回 null。
 * 判斷同 route-helpers 的 listingBlocked 前兩個條件：組織種類不是屋主，或物件有來源（業者經申請看得到的物件）。
 * 所有權未核對與物件已封存不在這裡判斷，點了才由 API 回訊息。
 */
export function listerBlockedReason(orgKind: OrgKind, source: unknown): string | null {
  // 有來源的物件頁不得出現「屋主」二字（source-tag-screens.test.ts：業者看不到委託人的身分），所以原因另寫一句
  if (source !== null) return SOURCED_PROPERTY_BLOCKED_MESSAGE;
  return orgKind !== 'owner' ? LISTER_NOT_ALLOWED_MESSAGE : null;
}
