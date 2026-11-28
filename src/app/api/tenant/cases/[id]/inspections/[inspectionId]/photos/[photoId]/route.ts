import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { getFileStore, readVerifiedPhoto } from '@/lib/file-store';
import { findPhotoFileForLessee } from '@/lib/inspection-records';
import { idsOf, PHOTO_UNAVAILABLE, photoResponse, recordNotFound, type InspectionPhotoRouteCtx } from '@/lib/inspection-records/route-support';
import { caseNotFound, inTenantContext } from '@/lib/tenant/route';

// 承租人下載點交照片（MIL-135）。順序：withCaseMemberTx 檢查成員資格與動作 inspection.read，查檔案紀錄（草稿的照片查不到），
// 再在交易外讀 FileStore 並核對 SHA-256。檔案不在或內容與紀錄不符時回 404，不提供下載。結案後仍可下載。

export async function GET(_request: NextRequest, { params }: InspectionPhotoRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '' || ids.photoId === '') return caseNotFound();
  return inTenantContext(async (rc) => {
    const file = await withCaseMemberTx(rc, { caseId: ids.caseId, action: 'inspection.read' }, (tx) =>
      findPhotoFileForLessee(tx, ids.inspectionId, ids.photoId),
    );
    if (!file) return recordNotFound();
    const bytes = await readVerifiedPhoto(getFileStore('general'), file);
    return bytes ? photoResponse(bytes, file) : PHOTO_UNAVAILABLE();
  });
}
