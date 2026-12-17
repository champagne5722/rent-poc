import { appendAudit } from '@/lib/audit';
import type { StoredPhoto } from '@/lib/file-store';
import { isUlid, newUlid } from '@/lib/pg/ulid';
import type { OrgTx } from '@/lib/pg/with-tx';

// 動產照片（#513，規格 #461，migration 0030_properties）。所有方法在 withTx 給的 tx 內執行，組織由交易的 app.org_id 決定，RLS 負責隔離。
// 檔案本體在 FileStore，資料表只存物件鍵與 SHA-256。交易內不得有 I/O，所以寫檔與刪檔由呼叫端在交易外做：
//   新增：先 checkCanAddMovablePhoto，再 storePhoto 寫檔，再開交易 addMovablePhoto。交易失敗時 discardPhoto。
//   移除：交易內 removeMovablePhoto 刪資料列並回物件鍵，提交後呼叫端再刪檔。
// 動產的照片不是證據紀錄，使用者得移除。不再使用的動產不得新增或移除。上限是儲存量的設定值，不是法律要求。
// 資料庫的觸發器是最後一道守門：這裡先鎖動產那一列再計數，並行上傳時後到的回 too_many，不會讓交易中止。

/** 每件動產的照片上限。資料庫的 org.movable_photo_limit() 是同一個值，測試核對兩邊相同。 */
export const MAX_PHOTOS_PER_MOVABLE = 5;

/** 動產照片的檔案儲存區域，物件鍵是 org/<org_id>/movable/<動產編號>/<檔名>。 */
export const MOVABLE_PHOTO_AREA = 'movable';

export interface MovablePhoto {
  id: string;
  movable_id: string;
  content_type: 'image/jpeg' | 'image/png';
  byte_size: number;
  file_name: string;
  uploaded_by_party_id: string | null;
  created_at: string;
}

export type MovablePhotoFailure = 'not_found' | 'retired' | 'too_many' | 'bad_object_key';

interface PhotoRow {
  id: string;
  movable_id: string;
  content_type: MovablePhoto['content_type'];
  byte_size: number;
  file_name: string;
  uploaded_by_party_id: string | null;
  created_at: Date;
}

const PHOTO_COLUMNS = 'id, movable_id, content_type, byte_size, file_name, uploaded_by_party_id, created_at';

const toPhoto = (r: PhotoRow): MovablePhoto => ({
  id: r.id,
  movable_id: r.movable_id,
  content_type: r.content_type,
  byte_size: r.byte_size,
  file_name: r.file_name,
  uploaded_by_party_id: r.uploaded_by_party_id,
  created_at: r.created_at.toISOString(),
});

/** 鎖動產那一列，回使用狀態。別的組織的與不存在的動產都回 null。鎖到交易結束，並行的新增、移除與標記不再使用因此排隊。 */
async function lockMovable(tx: OrgTx, movableId: string): Promise<'in_use' | 'retired' | null> {
  if (!isUlid(movableId)) return null;
  const { rows } = await tx.query<{ status: 'in_use' | 'retired' }>('SELECT status FROM org.movables WHERE id = $1 FOR UPDATE', [movableId]);
  return rows[0]?.status ?? null;
}

async function countPhotos(tx: OrgTx, movableId: string): Promise<number> {
  const { rows } = await tx.query<{ n: number }>('SELECT count(*)::int AS n FROM org.movable_photos WHERE movable_id = $1', [movableId]);
  return rows[0].n;
}

/** 讀這件動產的照片，依上傳順序。別的組織的與不存在的動產回空陣列。 */
export async function listMovablePhotos(tx: OrgTx, movableId: string): Promise<MovablePhoto[]> {
  if (!isUlid(movableId)) return [];
  const { rows } = await tx.query<PhotoRow>(`SELECT ${PHOTO_COLUMNS} FROM org.movable_photos WHERE movable_id = $1 ORDER BY id`, [movableId]);
  return rows.map(toPhoto);
}

/** 上傳前的檢查，不鎖列：動產存在、使用中、還沒滿。通過後才寫檔，失敗就不寫檔。最後仍以 addMovablePhoto 的結果為準。 */
export async function checkCanAddMovablePhoto(tx: OrgTx, movableId: string): Promise<{ ok: true } | { ok: false; reason: MovablePhotoFailure }> {
  if (!isUlid(movableId)) return { ok: false, reason: 'not_found' };
  const { rows } = await tx.query<{ status: 'in_use' | 'retired' }>('SELECT status FROM org.movables WHERE id = $1', [movableId]);
  if (!rows[0]) return { ok: false, reason: 'not_found' };
  if (rows[0].status === 'retired') return { ok: false, reason: 'retired' };
  return (await countPhotos(tx, movableId)) >= MAX_PHOTOS_PER_MOVABLE ? { ok: false, reason: 'too_many' } : { ok: true };
}

export type AddMovablePhotoResult = { ok: true; photo: MovablePhoto } | { ok: false; reason: MovablePhotoFailure };

/**
 * 新增一張照片。stored 是已寫進 FileStore 的檔案。
 * 物件鍵必須以 org/<目前組織>/movable/<動產編號>/ 開頭，否則回 bad_object_key（資料庫的 CHECK 是最後一道）。
 * 成功時寫一筆稽核事件 movable.photo_add，payload 放照片編號與檔案類型。
 */
export async function addMovablePhoto(tx: OrgTx, movableId: string, stored: StoredPhoto): Promise<AddMovablePhotoResult> {
  const status = await lockMovable(tx, movableId);
  if (status === null) return { ok: false, reason: 'not_found' };
  if (status === 'retired') return { ok: false, reason: 'retired' };
  const prefixed = await tx.query<{ ok: boolean }>(
    `SELECT starts_with($1::text, 'org/' || current_setting('app.org_id', true) || '/${MOVABLE_PHOTO_AREA}/' || $2::text || '/') AS ok`,
    [stored.objectKey, movableId],
  );
  if (!prefixed.rows[0].ok) return { ok: false, reason: 'bad_object_key' };
  if ((await countPhotos(tx, movableId)) >= MAX_PHOTOS_PER_MOVABLE) return { ok: false, reason: 'too_many' };

  const { rows } = await tx.query<PhotoRow>(
    `INSERT INTO org.movable_photos (id, org_id, movable_id, object_key, sha256, content_type, byte_size, file_name)
     VALUES ($1, current_setting('app.org_id', true), $2, $3, $4, $5, $6, $7)
     RETURNING ${PHOTO_COLUMNS}`,
    [newUlid(), movableId, stored.objectKey, stored.sha256, stored.contentType, stored.byteSize, stored.fileName],
  );
  const photo = toPhoto(rows[0]);
  await appendAudit(tx, {
    action: 'movable.photo_add',
    object: { type: 'movable', id: movableId },
    payload: { photo_id: photo.id, content_type: photo.content_type },
  });
  return { ok: true, photo };
}

export type RemoveMovablePhotoResult = { ok: true; objectKey: string } | { ok: false; reason: 'not_found' | 'retired' };

/**
 * 移除一張照片，刪資料列。成功回物件鍵，呼叫端在交易提交後刪檔。寫一筆稽核事件 movable.photo_remove，payload 放照片編號。
 * 照片不屬於這件動產（含別的組織的）與不存在的照片，結果相同：not_found。
 */
export async function removeMovablePhoto(tx: OrgTx, movableId: string, photoId: string): Promise<RemoveMovablePhotoResult> {
  const status = await lockMovable(tx, movableId);
  if (status === null || !isUlid(photoId)) return { ok: false, reason: 'not_found' };
  if (status === 'retired') {
    const exists = await tx.query('SELECT 1 FROM org.movable_photos WHERE id = $1 AND movable_id = $2', [photoId, movableId]);
    return { ok: false, reason: exists.rows.length === 0 ? 'not_found' : 'retired' };
  }
  const { rows } = await tx.query<{ object_key: string }>('DELETE FROM org.movable_photos WHERE id = $1 AND movable_id = $2 RETURNING object_key', [
    photoId,
    movableId,
  ]);
  if (!rows[0]) return { ok: false, reason: 'not_found' };
  await appendAudit(tx, { action: 'movable.photo_remove', object: { type: 'movable', id: movableId }, payload: { photo_id: photoId } });
  return { ok: true, objectKey: rows[0].object_key };
}

export interface MovablePhotoFile {
  objectKey: string;
  sha256: string;
  contentType: string;
  fileName: string;
}

/** 下載用：查出一張照片的物件鍵與 SHA-256。別的組織的、不屬於這件動產的與不存在的照片都回 null。 */
export async function findMovablePhotoFile(tx: OrgTx, movableId: string, photoId: string): Promise<MovablePhotoFile | null> {
  if (!isUlid(movableId) || !isUlid(photoId)) return null;
  const { rows } = await tx.query<{ object_key: string; sha256: string; content_type: string; file_name: string }>(
    'SELECT object_key, sha256, content_type, file_name FROM org.movable_photos WHERE id = $1 AND movable_id = $2',
    [photoId, movableId],
  );
  const r = rows[0];
  return r ? { objectKey: r.object_key, sha256: r.sha256, contentType: r.content_type, fileName: r.file_name } : null;
}
