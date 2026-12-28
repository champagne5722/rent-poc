import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { submitInspection, type SubmitResult } from '@/lib/inspection-records';
import { dispatchNotices, idsOf, inLessorSideTx, submitFailureResponse, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';

// 出租方送出點交紀錄，視為出租方確認（MIL-135）。權限是 inspection.record，主辦組織的成員；代管案件的業者不能代辦點交時，由屋主做（#1603，inLessorSideTx）。
// 送出後內容由資料庫的觸發器擋修改，只得新增補充紀錄。
// 必填：點交日期、電表度數、瓦斯表度數、每一列設備的狀態。缺欄位回 422 incomplete，訊息列出缺的欄位。
// 送出時通知每位承租人與共同承租人：只寄 email，內容不放屋況細節，只放「有一筆入住點交待你確認」與連結。
// 承租人不上線時平台不代為確認，點交停在待承租人確認，沒有逾期視為確認。
// 回應：200 { data: InspectionView }。

export async function POST(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();

  const outcome: { result: SubmitResult | null; orgId: string } = { result: null, orgId: '' };
  const response = await inLessorSideTx('inspection.record', ids.caseId, async (tx, actor) => {
    outcome.orgId = actor.orgId;
    const result = await submitInspection(tx, { caseId: ids.caseId, recordId: ids.inspectionId, actorPartyId: actor.partyId });
    outcome.result = result;
    return result.ok ? jsonOk({ data: result.view }) : submitFailureResponse(result);
  });
  if (outcome.result?.ok) await dispatchNotices(outcome.orgId, outcome.result.notices);
  return response;
}
