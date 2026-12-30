import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { reevaluateMoveOut } from '@/lib/inspection-records';
import { inHostOrgTx } from '@/lib/inspection-records/route-support';

// 重新檢查退租點交並推進案件（#1720）。已經卡住的案件的出口：案件在退租中，推進到結算中的前提早就成立
// （雙方確認、點交證明完成、記錄在系統外完成，或已標記視為完成），卻因為成立的當下案件不在退租中而沒有被評估過。
// 這支 route 不替任何人確認，也不新增規則：照現有的判斷重新評估一次，成立就走案件狀態機進結算中。
// 權限沿用 inspection.deem_complete：同樣是出租方宣告退租點交已完成、讓案件進結算中，同一批人，案件在退租中。
// 回應：200 { data: { state: 'settling', via } }。
// 錯誤：409 prerequisites_missing（前提還沒成立，missing 用逗號列出缺什麼，什麼都不寫）；409 not_applicable（委託管理類案件沒有退租）。

export async function POST(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inHostOrgTx('inspection.deem_complete', caseId, async (tx, rc) => {
    const result = await reevaluateMoveOut(tx, { caseId, actorPartyId: rc.partyId });
    if (!result.ok) return result.reason === 'not_found' ? caseNotFound() : jsonError(409, '這種案件沒有退租', 'not_applicable');
    const { outcome } = result;
    if (outcome.advanced) return jsonOk({ data: { state: 'settling', via: outcome.via } });
    if (outcome.reason === 'prerequisites_missing') {
      return jsonError(409, '退租點交還沒完成，案件還不能進結算中', { extra: { code: 'prerequisites_missing', missing: outcome.missing.join(',') } });
    }
    return jsonError(409, '案件不在退租中，或現在不能推進', outcome.reason);
  });
}
