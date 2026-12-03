import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { discardPhoto, getFileStore, PHOTO_ERROR_MESSAGES, readPhotoUpload, storePhoto, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { addMovablePhoto, checkCanAddMovablePhoto, listMovablePhotos, MOVABLE_PHOTO_AREA } from '@/lib/movables';
import { movableFailure, movablePhotoFailure } from '@/lib/movables/input';
import { inOrgTxAs } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

// 格式錯誤的 ID、別的組織的 ID、不存在的 ID，回應必須逐位元相同。
const notFound = () => {
  const { status, message } = movableFailure('not_found');
  return jsonError(status, message);
};

// 讀這件動產的照片列表（#513）。所有組織角色都能讀。回照片編號、類型、大小、檔名與上傳時間，不回物件鍵。
// 回應：200 { data: MovablePhoto[] }。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id } = await params;
  return inOrgTxAs(async (tx) => {
    await authorize(tx, 'movable.read', { type: 'org' });
    if (!isUlid(id)) return notFound();
    const exists = await tx.query('SELECT 1 FROM org.movables WHERE id = $1', [id]);
    return exists.rows.length === 0 ? notFound() : jsonOk({ data: await listMovablePhotos(tx, id) });
  });
}

// 新增一張動產照片（#513）。管理員與業務人員。每件動產最多 5 張，不再使用的動產回 409。
// multipart/form-data：photo（檔案，JPEG 或 PNG，10 MB 以內，必填）。
// 檔案寫進 FileStore 在交易外：先過一次權限與狀態檢查（失敗就不寫檔），再寫檔，再開交易存物件鍵與 SHA-256。
// 交易失敗或被擋下（例如並行上傳讓動產滿了）時刪掉剛寫的檔。
// 回應：201 { data: MovablePhoto }。
export async function POST(request: NextRequest, { params }: Ctx) {
  const { id } = await params;

  // 第一個交易：權限與狀態檢查，取得組織編號。沒通過就不讀本文、不寫檔
  const pre: { orgId: string } = { orgId: '' };
  const denied = await inOrgTxAs(async (tx, rc) => {
    await authorize(tx, 'movable.photo.add', { type: 'org' });
    const checked = await checkCanAddMovablePhoto(tx, id);
    if (!checked.ok) {
      const { status, message } = movablePhotoFailure(checked.reason);
      return jsonError(status, message);
    }
    pre.orgId = rc.orgId;
    return jsonOk({ ok: true });
  });
  if (denied.status !== 200) return denied;

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return jsonError(400, '無法讀取上傳的表單');
  }
  const file = form.get('photo');
  if (typeof file === 'string' || file === null) return jsonError(400, '請上傳照片（欄位名 photo）');
  const read = await readPhotoUpload(file);
  if (!read.ok) return jsonError(read.error === 'too_large' ? 413 : 400, PHOTO_ERROR_MESSAGES[read.error]);

  const store = getFileStore('general');
  const stored: StoredPhoto = await storePhoto(store, pre.orgId, MOVABLE_PHOTO_AREA, id, read.upload);
  let saved = false;
  try {
    return await inOrgTxAs(async (tx) => {
      await authorize(tx, 'movable.photo.add', { type: 'org' });
      const result = await addMovablePhoto(tx, id, stored);
      if (!result.ok) {
        const { status, message } = movablePhotoFailure(result.reason);
        return jsonError(status, message);
      }
      saved = true;
      return jsonOk({ data: result.photo }, { status: 201 });
    });
  } finally {
    if (!saved) await discardPhoto(store, stored.objectKey);
  }
}
