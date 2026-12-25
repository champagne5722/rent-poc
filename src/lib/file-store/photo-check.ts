// 照片的規則（MIL-135；#1541 從畫面搬來）：大小上限、收哪些類型、不能上傳時的說明。畫面與伺服器用同一份。
// 沒有 I/O，也不匯入 Node 的模組，所以瀏覽器可以直接匯入這個檔（不要從 index.ts 匯入）。

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;

export const PHOTO_TYPES = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
} as const;
export type PhotoContentType = keyof typeof PHOTO_TYPES;

export const PHOTO_ACCEPTED_TYPES = Object.keys(PHOTO_TYPES) as readonly PhotoContentType[];

export type PhotoUploadError = 'empty' | 'too_large' | 'bad_type';

export const PHOTO_ERROR_MESSAGES: Record<PhotoUploadError, string> = {
  empty: '照片是空的',
  too_large: '照片不得超過 10 MB',
  bad_type: '照片只收 JPEG 與 PNG',
};

/**
 * 上傳前的檢查：檔案不能上傳時回原因，可以上傳時回 null。只看瀏覽器回報的類型與大小，讓使用者不必等上傳完才知道不行。
 * 伺服器看檔頭判斷類型，是最後一道檢查（photo-upload.ts 的 readPhotoUpload）。
 */
export function checkPhotoFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (file.size === 0) return PHOTO_ERROR_MESSAGES.empty;
  if (!(PHOTO_ACCEPTED_TYPES as readonly string[]).includes(file.type)) return PHOTO_ERROR_MESSAGES.bad_type;
  if (file.size > PHOTO_MAX_BYTES) return PHOTO_ERROR_MESSAGES.too_large;
  return null;
}
