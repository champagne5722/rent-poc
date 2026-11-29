import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { findRepairPhotoFile, type RepairPhotoFile } from '@/lib/repairs';
import { idsOf, PHOTO_UNAVAILABLE, photoResponse, readRepairResponse, type RepairPhotoRouteCtx } from '@/lib/repairs/route-support';

// 下載一張修繕照片（MIL-133）。權限是 repair.read。
// 順序：authorize()，再驗案件成員，再在交易外讀 FileStore 並核對 SHA-256。
// 檔案不在或內容與紀錄不符時回 404，不提供下載。沒有權限、不是成員與照片不存在是同一個回應。

export async function GET(_request: NextRequest, { params }: RepairPhotoRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.photoId === '') return caseNotFound();
  // 檔案紀錄在交易內查，把結果帶出交易，FileStore 在交易外讀（交易內不得有 I/O）
  const holder: { file: RepairPhotoFile | null } = { file: null };
  const response = await readRepairResponse(ids.caseId, async (tx, caseId) => {
    holder.file = await findRepairPhotoFile(tx, caseId, ids.repairId, ids.photoId);
    return holder.file === null ? null : { id: ids.photoId };
  });
  if (holder.file === null) return response;
  const bytes = await readVerifiedPhoto(getFileStore('general'), holder.file);
  return bytes ? photoResponse(bytes, holder.file) : PHOTO_UNAVAILABLE();
}
