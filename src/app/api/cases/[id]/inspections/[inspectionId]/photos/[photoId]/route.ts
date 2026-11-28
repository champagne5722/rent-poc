import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { discardPhoto, getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { jsonOk } from '@/lib/http';
import { findPhotoFile, removeDraftPhoto, type PhotoFile } from '@/lib/inspection-records';
import {
  draftFailureResponse,
  idsOf,
  inHostOrgTx,
  PHOTO_UNAVAILABLE,
  photoResponse,
  readInspectionResponse,
  recordNotFound,
  type InspectionPhotoRouteCtx,
} from '@/lib/inspection-records/route-support';

// 一張點交照片（MIL-135）。
//
// GET：下載照片。權限是 inspection.read（承租人讀不到草稿的照片，回 404）。順序：authorize()，再驗案件成員，
//   再在交易外讀 FileStore 並核對 SHA-256。檔案不在或內容與紀錄不符時回 404，不提供下載。
// DELETE：刪草稿的照片。權限是 inspection.record，只有主辦組織的成員。送出後與補充紀錄的照片不得刪（409）。
//   FileStore 的檔案在交易提交之後刪除。
// 回應：GET 是圖檔。DELETE 200 { data: { id } }。

export async function GET(_request: NextRequest, { params }: InspectionPhotoRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.photoId === '') return caseNotFound();
  // 檔案紀錄在交易內查，把結果帶出交易，FileStore 在交易外讀（交易內不得有 I/O）
  const holder: { file: PhotoFile | null } = { file: null };
  const response = await readInspectionResponse(ids.caseId, async (tx, caseId, audience) => {
    holder.file = await findPhotoFile(tx, caseId, ids.inspectionId, ids.photoId, audience);
    return holder.file === null ? null : { id: ids.photoId };
  });
  // 沒查到：沒有權限、不是成員、承租人讀草稿，或照片不存在。都是同一個回應
  if (holder.file === null) return response;
  const bytes = await readVerifiedPhoto(getFileStore('general'), holder.file);
  return bytes ? photoResponse(bytes, holder.file) : PHOTO_UNAVAILABLE();
}

export async function DELETE(_request: NextRequest, { params }: InspectionPhotoRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.photoId === '') return caseNotFound();
  const removed: { key: string | null } = { key: null };
  const response = await inHostOrgTx('inspection.record', ids.caseId, async (tx) => {
    const result = await removeDraftPhoto(tx, { caseId: ids.caseId, recordId: ids.inspectionId, photoId: ids.photoId });
    if (!result.ok) return result.reason === 'not_found' ? recordNotFound() : draftFailureResponse(result.reason);
    removed.key = result.objectKey;
    return jsonOk({ data: { id: ids.photoId } });
  });
  // 資料列已刪除並提交，才刪 FileStore 的檔案。檔案刪除失敗只留孤兒檔，不影響紀錄
  await discardPhoto(getFileStore('general'), removed.key);
  return response;
}
