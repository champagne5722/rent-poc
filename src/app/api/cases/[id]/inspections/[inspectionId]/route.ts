import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { getInspection, parseDraftPatch, updateDraft } from '@/lib/inspection-records';
import { draftFailureResponse, idsOf, inLessorSideTx, readInspectionResponse, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';

// 一筆點交紀錄（MIL-135）。
//
// GET：讀紀錄、照片清單、補充紀錄與確認進度。權限同 GET /api/cases/[id]/inspections。承租人讀不到草稿（回 404）。
// PATCH：改草稿的內容。權限是 inspection.record，主辦組織的成員；代管案件的業者不能代辦點交時，由屋主做（#1603，inLessorSideTx）。已送出的紀錄回 409 immutable_use_supplement，改用補充紀錄。
//   body 只收已知欄位：{ inspectedOn?: 'YYYY-MM-DD' | null, meters?: { electricity?, gas?, water?: number | null },
//   rows?: [{ rowNo, condition?, note? }], note?: string }。設備列只能改狀態與備註，名稱、數量與修繕責任來自合約快照。
// 回應：200 { data: InspectionView }。

export async function GET(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  return readInspectionResponse(ids.caseId, (tx, caseId, audience) => getInspection(tx, caseId, ids.inspectionId, audience));
}

export async function PATCH(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parseDraftPatch(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inLessorSideTx('inspection.record', ids.caseId, async (tx) => {
    const result = await updateDraft(tx, { caseId: ids.caseId, recordId: ids.inspectionId, patch: parsed.value });
    return result.ok ? jsonOk({ data: result.view }) : draftFailureResponse(result.reason);
  });
}
