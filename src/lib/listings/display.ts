// 刊登區塊的畫面文字與請求（#763，ADR-0101）。物件詳情的刊登區塊用。
// 被擋下的原因（沒有刊登權、物件未核對、地址讀不到、禁用字串）由 API 回傳，畫面顯示 API 的訊息。
import { callApi, type ApiCallResult } from '../api-call';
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
  publishConfirm: { title: '確定發布這筆刊登？', description: '發布後前台租屋頁的任何人都看得到下列內容。', ok: '發布', cancel: '取消' },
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
    areaUnreadable: '物件地址讀不到縣市與鄉鎮市區，修正物件地址後才能發布。',
  },
} as const;

export const UNLIST_REASON_LABEL: Record<UnlistReason, string> = {
  manual: '刊登者手動下架',
  case_signing: '合約送簽，自動下架',
  property_changed: '物件地址讀不到縣市與鄉鎮市區，自動下架',
  case_ended: '包租或委託租賃結束，自動下架',
  whole_unit_sublet: '整戶的轉租送簽，分租單位的刊登自動下架',
  sublet_unit_sublet: '分租單位的轉租送簽，整戶的刊登自動下架',
  case_handed_over: '委託管理結束，租約由屋主經手，自動下架',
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

/** 按「發布」前的確認視窗列出的內容：會公開的標題、租金、位置，與指定的經紀人（有指定時）。 */
export function publishConfirmRows(listing: Pick<Listing, 'title' | 'rent' | 'public_address'>, brokerName: string | null): [string, string][] {
  const rows: [string, string][] = [
    ['刊登標題', listing.title],
    ['租金', `$${listing.rent.toLocaleString('en-US')}`],
    ['公開位置', listing.public_address],
  ];
  if (brokerName) rows.push(['指定的經紀人', brokerName]);
  return rows;
}

/**
 * 還不能發布的原因；條件齊了是 null。畫面用它停用「發布」並在按鈕旁寫原因（#985）。
 * 順序與發布 API 的檢查相同（先地址、再位置）。伺服端的 409 維持不變：畫面是第一道，伺服器是第二道。
 * area 是物件地址讀出的縣市加鄉鎮市區，讀不到是 null。
 */
export function publishBlockedReason(listing: Pick<Listing, 'marked_lat' | 'marked_lng'>, area: string | null): string | null {
  if (!area) return LISTING_TEXT.location.areaUnreadable;
  if (!markedLocationOf(listing)) return LISTING_TEXT.location.needBeforePublish;
  return null;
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

/** 經紀業者發布時帶指定的經紀人（ADR-0106 決議 10）。 */
export const publishListingRequest = (id: string, brokerEmploymentId?: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/listings/${id}/publish`, { method: 'POST', ...(brokerEmploymentId ? { body: { broker_employment_id: brokerEmploymentId } } : {}) }, '發布失敗', fetcher);

export const unlistListingRequest = (id: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  callApi(`/api/listings/${id}/unlist`, { method: 'POST' }, '下架失敗', fetcher);

/** 沒有刊登權時的原因。route 與畫面共用同一句（ADR-0106 決議 6）。不寫「屋主」：業者的物件頁不顯示委託人的身分。 */
export const NO_LISTING_RIGHT_MESSAGE = '這個物件是經申請持有的。包租案件或委託租賃案件生效後，才能刊登';

/** 不能刊登或不能發布的原因文字。route 回 409 的訊息與畫面共用同一句（ADR-0106 決議 6）。 */
export const LISTING_BLOCKED_MESSAGE = {
  no_listing_right: NO_LISTING_RIGHT_MESSAGE,
  archived: '物件已封存，不能刊登',
  property_not_verified: '物件的所有權通過核對後才能刊登',
  unit_leased: '這個租賃單位有簽署中或生效中的租約，不能刊登',
} as const;

/**
 * 同一件包租之下另一邊的轉租送簽或生效時，不能刊登的原因（#1260）。route 回 409 的訊息與畫面共用同一句。
 * 鍵是 ListingEligibility 的 blockedBy。
 */
export const RELATED_SUBLET_BLOCKED_MESSAGE = {
  whole_unit: '這個物件的整戶有簽署中或生效中的轉租，分租單位不能刊登',
  sublet_unit: '這個物件的分租單位有簽署中或生效中的轉租，整戶不能刊登',
} as const;
