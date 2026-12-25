import { newUlid } from '../pg/ulid';
import { sha256Hex, type FileStore } from './file-store';
import { buildObjectKey, parseObjectKey, type ObjectKey } from './object-key';
import { PHOTO_MAX_BYTES, PHOTO_TYPES, type PhotoContentType, type PhotoUploadError } from './photo-check';

// 照片加雜湊的共用 helper（MIL-135 建立，MIL-133 修繕沿用）。
//
// 用法：
//   1. 交易外：readPhotoUpload(file) 驗大小與類型，得到 bytes 與 contentType。
//   2. 交易外：storePhoto(store, orgId, area, folder, upload) 寫進 FileStore，得到 key 與 SHA-256。
//   3. 交易內：把 StoredPhoto 的欄位存進自己的表。表的 object_key 欄位要 CHECK 以 org/<org_id>/<area>/ 開頭。
//   4. 交易失敗或重送：discardPhoto(store, key) 刪掉剛寫的檔，不留孤兒檔。
//   5. 下載：交易內查出 key 與 SHA-256，交易外 readVerifiedPhoto(store, record)，內容與紀錄不符時回 null，不提供下載。
//
// 交易內不得有 I/O（ADR-0012 決議 10），所以這裡的函式都不收 tx。key 一律含 org_id（見 object-key.ts）。
// 只收 JPEG 與 PNG，看檔案開頭的位元組判斷，不信任瀏覽器回報的 Content-Type。大小上限、類型與說明文字在 photo-check.ts，畫面用同一份。

export function sniffPhotoType(bytes: Uint8Array): PhotoContentType | null {
  const startsWith = (...sig: number[]) => sig.every((b, i) => bytes[i] === b);
  if (startsWith(0xff, 0xd8, 0xff)) return 'image/jpeg';
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return 'image/png';
  return null;
}

/** 顯示用的檔名：去掉路徑、控制字元，最長 200 字。去掉後是空的就用預設名稱。 */
export function safeUploadName(name: string, fallback: string): string {
  const base = name.split(/[\\/]/).pop()!.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  const cut = [...base].slice(0, 200).join('');
  return cut === '' ? fallback : cut;
}

export interface PhotoUpload {
  bytes: Uint8Array;
  contentType: PhotoContentType;
  fileName: string;
}

/** 讀檔頭判斷類型要用的位元組數。要涵蓋 sniffPhotoType 看的最長簽名（PNG 的 8 個位元組）。 */
const SNIFF_BYTES = 8;

/** readPhotoUpload 收的檔案：瀏覽器的 File 與 Blob 都符合。slice 讓伺服器只讀開頭，不必把超過上限的檔整個讀進記憶體。 */
export interface PhotoUploadSource {
  size: number;
  name: string;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
  arrayBuffer(): Promise<ArrayBuffer>;
}

/**
 * 驗上傳的檔案。通過回 bytes、類型與安全的檔名。
 * 回報原因的順序：空檔、類型、大小，與畫面的 checkPhotoFile 相同（#1578）。
 * 類型看檔頭；先只讀開頭的位元組，類型正確而且沒超過上限才把整個檔讀進記憶體。
 */
export async function readPhotoUpload(file: PhotoUploadSource): Promise<
  { ok: true; upload: PhotoUpload } | { ok: false; error: PhotoUploadError }
> {
  if (file.size === 0) return { ok: false, error: 'empty' };
  const head = new Uint8Array(await file.slice(0, SNIFF_BYTES).arrayBuffer());
  const contentType = sniffPhotoType(head);
  if (!contentType) return { ok: false, error: 'bad_type' };
  if (file.size > PHOTO_MAX_BYTES) return { ok: false, error: 'too_large' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  return { ok: true, upload: { bytes, contentType, fileName: safeUploadName(file.name, `照片.${PHOTO_TYPES[contentType]}`) } };
}

export interface StoredPhoto {
  objectKey: ObjectKey;
  sha256: string;
  contentType: PhotoContentType;
  byteSize: number;
  fileName: string;
}

/** 寫進 FileStore。key 是 org/<orgId>/<area>/<folder>/<新 ULID>.<副檔名>，SHA-256 由這裡算。 */
export async function storePhoto(store: FileStore, orgId: string, area: string, folder: string, upload: PhotoUpload): Promise<StoredPhoto> {
  const objectKey = buildObjectKey(orgId, area, folder, `${newUlid()}.${PHOTO_TYPES[upload.contentType]}`);
  await store.write(objectKey, upload.bytes, { contentType: upload.contentType });
  return {
    objectKey,
    sha256: sha256Hex(upload.bytes),
    contentType: upload.contentType,
    byteSize: upload.bytes.byteLength,
    fileName: upload.fileName,
  };
}

/** 刪掉剛寫、沒被任何紀錄引用的檔。失敗只記錄，不往外丟（呼叫端已經在處理別的錯誤）。 */
export async function discardPhoto(store: FileStore, key: string | null | undefined): Promise<void> {
  if (!key) return;
  try {
    await store.delete(parseObjectKey(key));
  } catch (error) {
    console.error('[photo-upload] 刪除未使用的照片失敗', error);
  }
}

/** 讀檔並核對 SHA-256。檔案不在，或內容與紀錄不符，回 null（呼叫端不提供下載）。讀取本身失敗（權限、網路）往外丟。 */
export async function readVerifiedPhoto(store: FileStore, record: { objectKey: string; sha256: string }): Promise<Uint8Array | null> {
  const bytes = await store.read(parseObjectKey(record.objectKey));
  if (!bytes) return null;
  if (sha256Hex(bytes) !== record.sha256) {
    console.error(`[photo-upload] ${record.objectKey} 的內容與紀錄的 SHA-256 不符，不提供下載`);
    return null;
  }
  return bytes;
}
