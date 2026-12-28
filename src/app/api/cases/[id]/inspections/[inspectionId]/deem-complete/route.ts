import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { markDeemedCompleted } from '@/lib/inspection-records';
import { deemFailureResponse, idsOf, inLessorSideTx, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';

// 標記視為完成點交（MIL-136，租賃住宅市場發展及管理條例第 12 條第 1 項）。權限是 inspection.deem_complete，主辦組織的成員；代管案件的業者不能代辦點交時，由屋主做（#1603，inLessorSideTx）。
// 條件：退租點交、待承租人確認、有催告、所定期限最晚的那一筆已屆至（資料庫的台北日期晚於所定期限，期限當天不算）、
// 全部承租人還沒有都確認。資料庫的觸發器守同一條規則。平台不判斷期限是否相當。
// 紀錄的狀態是 deemed_completed，與承租人確認的 confirmed 分開，並記下依據的催告。
// 標記之後案件進 settling（同一個交易）。沒有 request body。
// 回應：200 { data: { view: InspectionView, noticeId, caseAdvanced } }。

export async function POST(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '') return caseNotFound();
  return inLessorSideTx('inspection.deem_complete', ids.caseId, async (tx, actor) => {
    const result = await markDeemedCompleted(tx, { caseId: ids.caseId, recordId: ids.inspectionId, actorPartyId: actor.partyId });
    return result.ok
      ? jsonOk({ data: { view: result.view, noticeId: result.noticeId, caseAdvanced: result.advance.advanced } })
      : deemFailureResponse(result);
  });
}
