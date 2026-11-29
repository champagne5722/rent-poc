import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { parseTransition, transitionRepair } from '@/lib/repairs';
import { idsOf, inHostOrgTx, transitionFailureResponse, type RepairRouteCtx } from '@/lib/repairs/route-support';

// 修繕的狀態轉移（MIL-133）。權限是 repair.manage，只有主辦組織的成員。
// 轉移規則在純函式 decideRepairTransition：只能往前（已報修、處理中、已完成），未完成的紀錄得取消。
// body：
//   { type: 'start' }                    開始處理。處理者記為呼叫的人
//   { type: 'complete', cost, payer, completedOn?, repairedBy?, advancedBy?, settlementMethod?, settlementOn? }
//                                        完成。必須有費用（整數新台幣元，得為 0）與付款方（lessor、owner、lessee、other）
//   { type: 'cancel', reason? }          取消
// 完成與取消之後整列不得修改。平台只記錄費用與付款方，不付款，不寫鏡像帳，不計算租金扣除。
// 回應：200 { data: RepairView }。

export async function POST(request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parseTransition(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inHostOrgTx('repair.manage', ids.caseId, async (tx, rc, grant) => {
    const result = await transitionRepair(tx, {
      caseId: ids.caseId,
      repairId: ids.repairId,
      actorPartyId: rc.partyId,
      transition: parsed.value,
      onBehalf: grant.onBehalf,
    });
    return result.ok ? jsonOk({ data: result.view }) : transitionFailureResponse(result.reason);
  });
}
