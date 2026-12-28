import { NextRequest } from 'next/server';
import { dataOrgId } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { discardPhoto, getFileStore, PHOTO_ERROR_MESSAGES, readPhotoUpload, storePhoto, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { addRepairPhoto, checkCanAddRepairPhoto, parseCaption } from '@/lib/repairs';
import { idsOf, inHostOrgTx, photoFailureResponse, type RepairRouteCtx } from '@/lib/repairs/route-support';

// 新增一張修繕照片（MIL-133 決定 5）。權限是 repair.manage，只有主辦組織的成員。
// multipart/form-data：photo（檔案，JPEG 或 PNG，10 MB 以內，必填）、caption（選填，200 字以內）。每筆紀錄最多 20 張。
// 紀錄完成或取消之後回 409 immutable。照片只增不改。
// 檔案寫進 FileStore 在交易外：先過一次權限與狀態檢查（失敗就不寫檔），再寫檔，再開交易存 key 與 SHA-256。交易失敗時刪掉剛寫的檔。
// 回應：201 { data: RepairPhoto }。

export async function POST(request: NextRequest, { params }: RepairRouteCtx) {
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
  const caption = parseCaption(form.get('caption') ?? undefined);
  if (!caption.ok) return jsonError(400, caption.error);

  // 第一個交易：權限與狀態檢查，取得資料所在的組織（檔案跟著案件放）。沒通過就不寫檔
  const pre: { orgId: string } = { orgId: '' };
  const denied = await inHostOrgTx('repair.manage', ids.caseId, async (tx) => {
    const checked = await checkCanAddRepairPhoto(tx, ids.caseId, ids.repairId);
    if (!checked.ok) return photoFailureResponse(checked.reason);
    pre.orgId = dataOrgId(tx);
    return jsonOk({ ok: true });
  });
  if (denied.status !== 200) return denied;

  const store = getFileStore('general');
  const stored: StoredPhoto = await storePhoto(store, pre.orgId, 'repair', ids.repairId, read.upload);
  let saved = false;
  try {
    return await inHostOrgTx('repair.manage', ids.caseId, async (tx, rc, grant) => {
      const result = await addRepairPhoto(tx, {
        caseId: ids.caseId,
        repairId: ids.repairId,
        actorPartyId: rc.partyId,
        stored,
        caption: caption.value,
        onBehalf: grant.onBehalf,
      });
      if (!result.ok) return photoFailureResponse(result.reason);
      saved = true;
      return jsonOk({ data: result.photo }, { status: 201 });
    });
  } finally {
    if (!saved) await discardPhoto(store, stored.objectKey);
  }
}
