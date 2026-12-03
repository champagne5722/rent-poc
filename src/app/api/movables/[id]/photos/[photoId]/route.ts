import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { discardPhoto, getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { findMovablePhotoFile, removeMovablePhoto, type MovablePhotoFile } from '@/lib/movables';
import { movableFailure, movablePhotoFailure } from '@/lib/movables/input';
import { inOrgTx } from '@/lib/org-route';

type Ctx = { params: Promise<{ id: string; photoId: string }> };

// 格式錯誤的 ID、別的組織的、不屬於這件動產的、不存在的，回應必須逐位元相同。
const notFound = () => {
  const { status, message } = movableFailure('not_found');
  return jsonError(status, message);
};

// 下載一張動產照片（#513）。所有組織角色都能讀。承租人沒有組織脈絡，進不來。
// 順序：authorize()，交易內查物件鍵與 SHA-256，交易外讀 FileStore 並核對。
// 檔案不在或內容與紀錄不符時回 404，不提供下載。
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id, photoId } = await params;
  const holder: { file: MovablePhotoFile | null } = { file: null };
  const response = await inOrgTx(async (tx) => {
    await authorize(tx, 'movable.read', { type: 'org' });
    holder.file = await findMovablePhotoFile(tx, id, photoId);
    return holder.file === null ? notFound() : jsonOk({ ok: true });
  });
  if (holder.file === null) return response;
  const bytes = await readVerifiedPhoto(getFileStore('general'), holder.file);
  if (!bytes) return jsonError(404, '照片暫時無法讀取');
  return new Response(new Uint8Array(bytes), {
    headers: {
      'Content-Type': holder.file.contentType,
      'Content-Disposition': 'inline',
      // 屋主的動產照片，不讓共用快取留存，也不讓瀏覽器猜類型
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

// 移除一張動產照片（#513）。管理員與業務人員。動產的照片不是證據紀錄，所以能移除。不再使用的動產回 409。
// 交易內刪資料列並寫稽核事件，提交後才刪檔案（交易內不得有 I/O）。
// 回應：200 { data: { id } }。
export async function DELETE(_request: NextRequest, { params }: Ctx) {
  const { id, photoId } = await params;
  const removed: { objectKey: string | null } = { objectKey: null };
  const response = await inOrgTx(async (tx) => {
    await authorize(tx, 'movable.photo.remove', { type: 'org' });
    const result = await removeMovablePhoto(tx, id, photoId);
    if (!result.ok) {
      const { status, message } = movablePhotoFailure(result.reason);
      return jsonError(status, message);
    }
    removed.objectKey = result.objectKey;
    return jsonOk({ data: { id: photoId } });
  });
  if (response.status === 200 && removed.objectKey !== null) await discardPhoto(getFileStore('general'), removed.objectKey);
  return response;
}
