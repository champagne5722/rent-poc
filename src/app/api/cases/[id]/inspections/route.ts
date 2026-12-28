import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { createInspection, INSPECTION_KINDS, listInspections, type InspectionKind } from '@/lib/inspection-records';
import { createFailureResponse, inLessorSideTx, readInspectionResponse } from '@/lib/inspection-records/route-support';

// 案件的點交紀錄（MIL-135，ADR-0051 決議 3）。
//
// GET：列出案件的點交紀錄（含照片清單、補充紀錄、確認進度），入住在前。權限是 inspection.read。
//   主辦組織的成員看全部（含草稿）。案件成員（別的組織的屋主）走 withCaseMemberTx，出租人關係看全部，承租人關係看不到草稿。
// POST：建立點交的草稿。權限是 inspection.record，主辦組織的成員；代管案件的業者不能代辦點交時，由屋主做（#1603，inLessorSideTx）。body：{ kind: 'move_in' | 'move_out' }（省略時就是 move_in）。
//   租賃、包租與轉租案件的目前合約已完成才能建立。入住點交要案件在 active。退租點交（MIL-136）要案件在 move_out，
//   先用 POST /api/cases/[id]/move-out 發起退租。同一個案件同一個種類只有一筆。
//   設備列從合約凍結的設備附件快照，之後不再讀合約。
//   退租點交的 InspectionView 多一個 comparison：逐列與度數對照入住點交，沒有入住點交時對照合約的設備附件。
//   GET 另有 meta.canWrite：呼叫者現在能不能寫入點交（主辦組織的寫入角色，或代管案件自己做點交的屋主；案件在 active 或 move_out）。畫面靠它決定要不要顯示按鈕。
// 回應：GET 200 { data: InspectionView[], meta: { canWrite } }。POST 201 { data: InspectionView }。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return readInspectionResponse(caseId, (tx, id, audience) => listInspections(tx, id, audience), { withMeta: true });
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const body = await readJson(request);
  const kind = (typeof body === 'object' && body !== null && 'kind' in body ? (body as { kind: unknown }).kind : 'move_in') as InspectionKind;
  if (!INSPECTION_KINDS.includes(kind)) return jsonError(400, 'kind 必須是 move_in 或 move_out');

  return inLessorSideTx('inspection.record', caseId, async (tx, actor) => {
    const result = await createInspection(tx, { caseId, kind, actorPartyId: actor.partyId });
    if (!result.ok) return createFailureResponse(result.reason, kind);
    return jsonOk({ data: result.view }, { status: 201 });
  });
}
