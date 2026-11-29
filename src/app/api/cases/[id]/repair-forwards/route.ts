import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { createForwardRecord, parseForwardInput } from '@/lib/repairs';
import { createFailureResponse, inHostOrgTx } from '@/lib/repairs/route-support';

// 記一筆「已轉知屋主」（MIL-133 決定 7）。權限是 repair.forward，只有代管案件的主辦組織（代管業者）的寫入角色。
// 委託範圍不含修繕時，代管業者不能處理修繕（repair.manage 被拒），但能記下「收到報修，已轉知屋主」。
// 這筆紀錄不能改狀態，寫入後不得修改，承租人與屋主讀得到，不得刪除（至少保存 5 年）。它不進未完成修繕數。
// body：{ description, relatedRecordId?, reportedOn?, reporterPartyId?, channel?, lessorNotifiedOn?, lessorNotifiedVia?, lessorRespondedOn?, lessorResponse? }。
//   relatedRecordId 指向同一個案件的修繕紀錄（例如承租人已報修的那一筆）。lessorNotifiedOn 省略時用今天。
// 回應：201 { data: RepairView }。

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseForwardInput(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inHostOrgTx('repair.forward', caseId, async (tx, rc, grant) => {
    const result = await createForwardRecord(tx, { caseId, actorPartyId: rc.partyId, forward: parsed.value, onBehalf: grant.onBehalf });
    if (!result.ok) return createFailureResponse(result.reason);
    return jsonOk({ data: result.view }, { status: 201 });
  });
}
