import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { parseDemandNotice, recordDemandNotice } from '@/lib/inspection-records';
import { demandNoticeFailureResponse, idsOf, inLessorSideTx, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';

// 記催告（MIL-136，租賃住宅市場發展及管理條例第 12 條第 1 項）。權限是 inspection.demand_notice，主辦組織的成員；代管案件的業者不能代辦點交時，由屋主做（#1603，inLessorSideTx）。
// 退租點交送出後，承租人不配合時，出租方定期限催告。body：{ noticedOn, deadlineOn, method, content }。
//   noticedOn 催告日。deadlineOn 所定期限（最後一天，含），由出租方自己填，系統不給預設天數，也不判斷是否相當。
//   method：registered_letter（存證信函）、email、sms（簡訊）、other（其他）。content 是催告內容。
// 規則：只有退租點交，必須在待承租人確認。催告日不得晚於今天，所定期限必須在今天之後（用資料庫的台北日期）。
// 記了催告不會推進案件，也不會把點交標為完成：所定期限屆至之後，用 POST .../deem-complete 標記。
// 催告只增不改。同一份點交可以記多筆，視為完成依據所定期限最晚的那一筆。
// 回應：201 { data: { view: InspectionView, noticeId } }。view.demand 有全部催告與 canDeemCompleted。

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '') return caseNotFound();
  const parsed = parseDemandNotice(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inLessorSideTx('inspection.demand_notice', ids.caseId, async (tx, actor) => {
    const result = await recordDemandNotice(tx, { caseId: ids.caseId, recordId: ids.inspectionId, actorPartyId: actor.partyId, notice: parsed.value });
    return result.ok ? jsonOk({ data: { view: result.view, noticeId: result.noticeId } }, { status: 201 }) : demandNoticeFailureResponse(result.reason);
  });
}
