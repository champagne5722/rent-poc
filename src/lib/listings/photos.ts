// 刊登照片的讀寫（#866，ADR-0114，migration 0300）。所有方法在 withTx 給的 tx 內執行，RLS 負責隔離。
// 交易內不得有 I/O（ADR-0012 決議 10），所以寫檔與刪檔由 route 在交易外做：
//   新增：先 checkCanAddListingPhoto，再 renderListingPhoto 與 storeListingPhoto，再開交易 addListingPhoto。失敗時 discardListingPhoto。
//   移除：交易內 removeListingPhoto 刪資料列並回檔案位置，提交後才刪檔。
// 公開的照片由資料庫觸發器同步，這裡不直接寫 control.published_listing_photos。
import { buildObjectKey, discardPhoto, sha256Hex, type FileStore } from '../file-store';
import { isUlid, newUlid } from '../pg/ulid';
import type { OrgTx } from '../pg/with-tx';
import { LISTING_PHOTO_CONTENT_TYPE, LISTING_PHOTO_SIZES, MAX_PHOTOS_PER_LISTING, type ListingPhotoSize } from './photo-request';

/** 物件鍵是 org/<org_id>/listing/<刊登編號>/<檔名>。資料庫的 CHECK 認這個區域。 */
const AREA = 'listing';

export interface PhotoFile {
  objectKey: string;
  sha256: string;
}
export type StoredListingPhoto = Record<ListingPhotoSize, PhotoFile>;

/** 寫兩個尺寸。第二個寫失敗時把第一個刪掉，不留孤兒檔。 */
export async function storeListingPhoto(store: FileStore, orgId: string, listingId: string, image: Record<ListingPhotoSize, Uint8Array>): Promise<StoredListingPhoto> {
  const name = newUlid();
  const written: Partial<StoredListingPhoto> = {};
  try {
    for (const size of LISTING_PHOTO_SIZES) {
      const key = buildObjectKey(orgId, AREA, listingId, `${name}-${size}.webp`);
      written[size] = { objectKey: key, sha256: sha256Hex(image[size]) };
      await store.write(key, image[size], { contentType: LISTING_PHOTO_CONTENT_TYPE });
    }
    return written as StoredListingPhoto;
  } catch (error) {
    await discardListingPhoto(store, written);
    throw error;
  }
}

/** 刪掉兩個尺寸的檔。失敗只記錄。 */
export async function discardListingPhoto(store: FileStore, files: Partial<StoredListingPhoto>): Promise<void> {
  for (const size of LISTING_PHOTO_SIZES) await discardPhoto(store, files[size]?.objectKey);
}

export type ListingPhotoFailure = 'not_found' | 'too_many';

async function countPhotos(tx: OrgTx, listingId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.listing_photos WHERE listing_id = $1', [listingId]);
  return rows[0].n;
}

/** 鎖刊登那一列到交易結束。並行的上傳、設封面、移除與發布因此排隊。別的組織的與不存在的刊登回 false。 */
async function lockListing(tx: OrgTx, listingId: string): Promise<boolean> {
  if (!isUlid(listingId)) return false;
  return (await tx.query('SELECT 1 FROM org.listings WHERE id = $1 FOR UPDATE', [listingId])).rows.length > 0;
}

/** 處理影像前的檢查，不鎖列。最後仍以 addListingPhoto 的結果為準。 */
export async function checkCanAddListingPhoto(tx: OrgTx, listingId: string): Promise<boolean> {
  return (await countPhotos(tx, listingId)) < MAX_PHOTOS_PER_LISTING;
}

/** 新增一張，排在最後。 */
export async function addListingPhoto(tx: OrgTx, listingId: string, files: StoredListingPhoto): Promise<{ ok: true; id: string } | { ok: false; reason: ListingPhotoFailure }> {
  if (!(await lockListing(tx, listingId))) return { ok: false, reason: 'not_found' };
  if (!(await checkCanAddListingPhoto(tx, listingId))) return { ok: false, reason: 'too_many' };
  const id = newUlid();
  await tx.query(
    `INSERT INTO org.listing_photos (id, org_id, listing_id, position, card_key, card_sha256, full_key, full_sha256)
     VALUES ($1, current_setting('app.org_id', true), $2,
       (SELECT coalesce(max(position), 0) + 1 FROM org.listing_photos WHERE listing_id = $2), $3, $4, $5, $6)`,
    [id, listingId, files.card.objectKey, files.card.sha256, files.full.objectKey, files.full.sha256],
  );
  return { ok: true, id };
}

/** 設成封面：排到第一張，其餘順序不變。照片不屬於這筆刊登時回 false。 */
export async function setListingCover(tx: OrgTx, listingId: string, photoId: string): Promise<boolean> {
  if (!isUlid(photoId) || !(await lockListing(tx, listingId))) return false;
  const { rows } = await tx.query(
    `UPDATE org.listing_photos SET position = (SELECT min(position) - 1 FROM org.listing_photos WHERE listing_id = $1)
      WHERE id = $2 AND listing_id = $1 RETURNING id`,
    [listingId, photoId],
  );
  return rows.length > 0;
}

/** 移除一張，回檔案位置給呼叫端在提交後刪檔。照片不屬於這筆刊登時回 null。 */
export async function removeListingPhoto(tx: OrgTx, listingId: string, photoId: string): Promise<StoredListingPhoto | null> {
  if (!isUlid(photoId) || !(await lockListing(tx, listingId))) return null;
  const { rows } = await tx.query<FileRow>(`DELETE FROM org.listing_photos WHERE id = $1 AND listing_id = $2 RETURNING ${FILE_COLUMNS}`, [photoId, listingId]);
  return rows[0] ? toFiles(rows[0]) : null;
}

const FILE_COLUMNS = 'card_key, card_sha256, full_key, full_sha256';
interface FileRow {
  card_key: string;
  card_sha256: string;
  full_key: string;
  full_sha256: string;
}
const toFiles = (r: FileRow): StoredListingPhoto => ({
  card: { objectKey: r.card_key, sha256: r.card_sha256 },
  full: { objectKey: r.full_key, sha256: r.full_sha256 },
});

/** 後台縮圖用的檔案。 */
export async function findListingPhotoFiles(tx: OrgTx, listingId: string, photoId: string): Promise<StoredListingPhoto | null> {
  if (!isUlid(listingId) || !isUlid(photoId)) return null;
  const { rows } = await tx.query<FileRow>(`SELECT ${FILE_COLUMNS} FROM org.listing_photos WHERE id = $1 AND listing_id = $2`, [photoId, listingId]);
  return rows[0] ? toFiles(rows[0]) : null;
}
