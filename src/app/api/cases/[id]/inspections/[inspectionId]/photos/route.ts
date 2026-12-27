import { NextRequest } from 'next/server';
import { dataOrgId } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { discardPhoto, getFileStore, PHOTO_ERROR_MESSAGES, readPhotoUpload, storePhoto, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { addDraftPhoto, CAPTION_MAX_CHARS, checkCanAddDraftPhoto } from '@/lib/inspection-records';
import { draftFailureResponse, idsOf, inHostOrgTx, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';

// 草稿新增一張照片（MIL-135）。權限是 inspection.record，只有主辦組織的成員。
// multipart/form-data：photo（檔案，JPEG 或 PNG，10 MB 以內，必填）、rowNo（選填，這張照片對應哪一列設備）、caption（選填，200 字以內）。
// 每份紀錄最多 40 張。已送出的紀錄回 409 immutable_use_supplement，改用補充紀錄附照片。
// 檔案寫進 FileStore 在交易外：先過一次權限與狀態檢查（失敗就不寫檔），再寫檔，再開交易存 key 與 SHA-256。交易失敗時刪掉剛寫的檔。
// 回應：201 { data: InspectionPhoto }。

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();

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
  const rawRowNo = form.get('rowNo');
  let rowNo: number | null = null;
  if (typeof rawRowNo === 'string' && rawRowNo !== '') {
    rowNo = Number(rawRowNo);
    if (!Number.isSafeInteger(rowNo) || rowNo < 0) return jsonError(400, 'rowNo 必須是非負整數');
  }
  const rawCaption = form.get('caption');
  const caption = typeof rawCaption === 'string' ? rawCaption.trim() : '';
  if ([...caption].length > CAPTION_MAX_CHARS) return jsonError(400, `照片說明最長 ${CAPTION_MAX_CHARS} 字`);

  // 第一個交易：權限與狀態檢查，取得資料所在的組織（檔案跟著案件放）。沒通過就不寫檔
  const pre: { orgId: string } = { orgId: '' };
  const denied = await inHostOrgTx('inspection.record', ids.caseId, async (tx) => {
    const checked = await checkCanAddDraftPhoto(tx, ids.caseId, ids.inspectionId);
    if (!checked.ok) return draftFailureResponse(checked.reason);
    pre.orgId = dataOrgId(tx);
    return jsonOk({ ok: true });
  });
  if (denied.status !== 200) return denied;

  const store = getFileStore('general');
  const stored: StoredPhoto = await storePhoto(store, pre.orgId, 'inspection', ids.inspectionId, read.upload);
  let saved = false;
  try {
    const response = await inHostOrgTx('inspection.record', ids.caseId, async (tx, rc) => {
      const result = await addDraftPhoto(tx, { caseId: ids.caseId, recordId: ids.inspectionId, actorPartyId: rc.partyId, stored, rowNo, caption });
      if (!result.ok) return draftFailureResponse(result.reason);
      saved = true;
      return jsonOk({ data: result.photo }, { status: 201 });
    });
    return response;
  } finally {
    if (!saved) await discardPhoto(store, stored.objectKey);
  }
}
