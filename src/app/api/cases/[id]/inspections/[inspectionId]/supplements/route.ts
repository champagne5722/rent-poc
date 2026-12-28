import { NextRequest } from 'next/server';
import { dataOrgId } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { discardPhoto, getFileStore, storePhoto, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { addLessorSupplement, checkCanSupplement, parseSupplement } from '@/lib/inspection-records';
import {
  idsOf,
  inHostOrgTx,
  readSupplementRequest,
  supplementFailureResponse,
  type InspectionRouteCtx,
} from '@/lib/inspection-records/route-support';

// 出租方新增補充紀錄（MIL-135）。權限是 inspection.record，只有主辦組織的成員。
// 草稿不接受補充紀錄（409 record_is_draft），改直接修改內容。送出後（待承租人確認與已確認）才能補充。
// 請求：JSON { body, stance? }，或 multipart/form-data（body、最多三張 photo）。出租方的 stance 只能是 note。
// 補充紀錄只增不改，資料庫不給 UPDATE 與 DELETE 權限。補充紀錄的照片在同一個交易存入，不得修改與刪除。
// 回應：201 { data: { supplement, photos } }。

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const read = await readSupplementRequest(request);
  if (!read.ok) return read.response;
  const parsed = parseSupplement(read.value.fields, false);
  if (!parsed.ok) return jsonError(400, parsed.error);

  // 第一個交易：權限與狀態檢查，取得資料所在的組織（檔案跟著案件放）。沒通過就不寫檔
  const pre: { orgId: string } = { orgId: '' };
  const denied = await inHostOrgTx('inspection.record', ids.caseId, async (tx) => {
    const checked = await checkCanSupplement(tx, ids.caseId, ids.inspectionId, 'lessor');
    if (!checked.ok) return supplementFailureResponse(checked.reason);
    pre.orgId = dataOrgId(tx);
    return jsonOk({ ok: true });
  });
  if (denied.status !== 200) return denied;

  const store = getFileStore('general');
  const stored: StoredPhoto[] = [];
  let saved = false;
  try {
    for (const upload of read.value.uploads) stored.push(await storePhoto(store, pre.orgId, 'inspection', ids.inspectionId, upload));
    return await inHostOrgTx('inspection.record', ids.caseId, async (tx, rc) => {
      const result = await addLessorSupplement(tx, {
        caseId: ids.caseId,
        recordId: ids.inspectionId,
        actorPartyId: rc.partyId,
        supplement: parsed.value,
        photos: stored.map((s) => ({ stored: s, caption: '' })),
      });
      if (!result.ok) return supplementFailureResponse(result.reason);
      saved = true;
      return jsonOk({ data: { supplement: result.supplement, photos: result.photos } }, { status: 201 });
    });
  } finally {
    if (!saved) for (const s of stored) await discardPhoto(store, s.objectKey);
  }
}
