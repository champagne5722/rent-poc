// 刊登照片的畫面文字、網址與請求（#866）。瀏覽器與伺服端共用，不得匯入 sharp 或資料庫。
// 後台的刊登卡片換版型時沿用這個檔，只重寫元件。
import type { ApiCallResult } from '../api-call';

/** 每筆刊登的照片上限。資料庫的 org.listing_photo_limit() 是同一個值，測試核對兩邊相同。 */
export const MAX_PHOTOS_PER_LISTING = 10;

/** 存下來的兩種尺寸與長邊上限（像素）。card 給列表與縮圖，full 給租屋頁與放大。 */
export const LISTING_PHOTO_EDGES = { card: 800, full: 1600 } as const;
export type ListingPhotoSize = keyof typeof LISTING_PHOTO_EDGES;
export const LISTING_PHOTO_SIZES = Object.keys(LISTING_PHOTO_EDGES) as ListingPhotoSize[];
export const LISTING_PHOTO_CONTENT_TYPE = 'image/webp';

export const LISTING_PHOTO_TEXT = {
  title: '照片',
  rule: `JPEG 或 PNG，每張 10 MB 以內，最多 ${MAX_PHOTOS_PER_LISTING} 張。必須是這間租屋的實際狀況。`,
  privacy: '不要拍到門牌、人臉與文件。照片檔裡的拍攝位置，系統會自動移除。',
  add: '新增照片',
  uploading: '上傳中',
  full: `已有 ${MAX_PHOTOS_PER_LISTING} 張，移除後才能再新增`,
  cover: '封面',
  setCover: '設為封面',
  coverSet: '已設為封面',
  remove: '移除',
  removed: '已移除照片',
  removeConfirm: { title: '確定移除這張照片？', description: '前台會立即看不到，移除後不能復原。', ok: '移除', cancel: '取消' },
  missing: '這筆刊登還沒有照片，前台會顯示「刊登者尚未提供照片」。',
} as const;

const base = (listingId: string) => `/api/listings/${listingId}/photos`;

/** 前台圖片的網址，免登入。只有照片編號與尺寸，不得加入組織、物件或刊登的編號（ADR-0113）。 */
export const frontPhotoUrl = (photoId: string, size: ListingPhotoSize): string => `/api/rent/photos/${photoId}/${size}`;

/** 後台縮圖的網址，要登入才讀得到，草稿也能看。 */
export const listingPhotoUrl = (listingId: string, photoId: string): string => `${base(listingId)}/${photoId}`;

async function send<T>(url: string, init: RequestInit, fallback: string, fetcher: typeof fetch = fetch): Promise<ApiCallResult<T>> {
  try {
    const res = await fetcher(url, init);
    const json: { data?: T; error?: string } = await res.json().catch(() => ({}));
    return res.ok ? { ok: true, data: json.data as T } : { ok: false, message: json.error ?? fallback };
  } catch {
    return { ok: false, message: fallback };
  }
}

/** 伺服器一次收一張。 */
export function uploadListingPhoto(listingId: string, file: File, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> {
  const form = new FormData();
  form.set('photo', file);
  return send(base(listingId), { method: 'POST', body: form }, '上傳失敗，請再試一次', fetcher);
}

export const setListingCoverRequest = (listingId: string, photoId: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  send(`${base(listingId)}/${photoId}/cover`, { method: 'POST' }, '設定封面失敗', fetcher);

export const removeListingPhotoRequest = (listingId: string, photoId: string, fetcher?: typeof fetch): Promise<ApiCallResult<{ id: string }>> =>
  send(listingPhotoUrl(listingId, photoId), { method: 'DELETE' }, '移除失敗', fetcher);
