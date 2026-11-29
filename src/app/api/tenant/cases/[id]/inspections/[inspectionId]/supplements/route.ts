import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { discardPhoto, getFileStore, storePhoto, type StoredPhoto } from '@/lib/file-store';
import { jsonError, jsonOk } from '@/lib/http';
import { addLesseeSupplement, parseSupplement, prepareLesseeSupplement } from '@/lib/inspection-records';
import { idsOf, readSupplementRequest, supplementFailureResponse, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';
import { toTenantInspectionPhoto, toTenantInspectionSupplement } from '@/lib/tenant';
import { caseNotFound, inTenantContext } from '@/lib/tenant/route';

// 承租人新增補充紀錄，含不同意（MIL-135，ADR-0051 決議 3）。經 withCaseMemberTx，動作 inspection.supplement（MIL-141）。
// 案件在 active、move_out、settling 都能補充，結案後拒絕（回 404）。確認（inspection.confirm）在結算中仍然不行。
// 標示不同意（stance: 'disagree'）時，同一個交易通知主辦組織（站內，不放補充內容）。
// 送出後（待承租人確認與已確認）都能補充，不必先確認：承租人不同意時，用 stance: 'disagree' 留下意見，不另設拒絕狀態。
// 請求：JSON { body, stance? }，或 multipart/form-data（body、stance、最多三張 photo）。stance 是 note 或 disagree。
// 檔案寫進 FileStore 在交易外：先過一次權限與狀態檢查（取得案件所在的組織，失敗就不寫檔），再寫檔，再開交易存資料。
// 回應：201 { data: { supplement, photos } }。

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '') return caseNotFound();
  const read = await readSupplementRequest(request);
  if (!read.ok) return read.response;
  const parsed = parseSupplement(read.value.fields, true);
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inTenantContext(async (rc) => {
    const target = { caseId: ids.caseId, action: 'inspection.supplement' } as const;
    const prepared = await withCaseMemberTx(rc, target, (tx) => prepareLesseeSupplement(tx, ids.inspectionId));
    if (!prepared.ok) return supplementFailureResponse(prepared.reason);

    const store = getFileStore('general');
    const stored: StoredPhoto[] = [];
    let saved = false;
    try {
      for (const upload of read.value.uploads) stored.push(await storePhoto(store, prepared.orgId, 'inspection', ids.inspectionId, upload));
      const result = await withCaseMemberTx(rc, target, (tx) =>
        addLesseeSupplement(tx, { recordId: ids.inspectionId, supplement: parsed.value, photos: stored.map((s) => ({ stored: s, caption: '' })) }),
      );
      if (!result.ok) return supplementFailureResponse(result.reason);
      saved = true;
      return jsonOk({ data: { supplement: toTenantInspectionSupplement(result.supplement), photos: result.photos.map(toTenantInspectionPhoto) } }, { status: 201 });
    } finally {
      if (!saved) for (const s of stored) await discardPhoto(store, s.objectKey);
    }
  });
}
