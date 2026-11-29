// 上傳前的照片檢查（MIL-135 畫面段）。只看檔案的 type 與 size，讓使用者不必等上傳完才知道不行。
// 伺服器看檔頭判斷類型，是最後一道檢查（src/lib/file-store/photo-upload.ts）。這裡的上限要與它一致。

export const PHOTO_MAX_BYTES = 10 * 1024 * 1024;
export const PHOTO_ACCEPTED_TYPES = ['image/jpeg', 'image/png'] as const;

/** 檔案不能上傳時回原因，可以上傳時回 null。 */
export function checkPhotoFile(file: Pick<File, 'type' | 'size'>): string | null {
  if (file.size === 0) return '照片是空的';
  if (!(PHOTO_ACCEPTED_TYPES as readonly string[]).includes(file.type)) return '照片只收 JPEG 與 PNG';
  if (file.size > PHOTO_MAX_BYTES) return '照片不得超過 10 MB';
  return null;
}
