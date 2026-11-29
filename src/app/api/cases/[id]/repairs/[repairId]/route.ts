import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { getRepair, parseDetailsPatch, updateRepairDetails } from '@/lib/repairs';
import { idsOf, inHostOrgTx, readRepairResponse, updateFailureResponse, type RepairRouteCtx } from '@/lib/repairs/route-support';

// 一筆修繕紀錄（MIL-133）。
//
// GET：讀紀錄、照片清單與內部備註。權限同 GET /api/cases/[id]/repairs。主辦組織以外的人（屋主、承租人）讀不到內部備註（internalNotes 是 null）。承租人讀不到費用與付款方，除非付款方或墊付人是承租人。
// PATCH：改處理過程的欄位。權限是 repair.manage，只有主辦組織的成員。完成與取消之後回 409 immutable。
//   body 只收這些欄位，null 代表清掉：{ liabilityBasis, lessorNotifiedOn, lessorNotifiedVia, demandOn, demandVia, demandDeadline,
//   lessorRespondedOn, lessorResponse, entryNoticeOn, impactScope, impactFrom, impactTo, lesseeTerminatedOn }。
//   報修內容、報修人與設備附件列寫入後不得修改。都是處理者的自述，平台不判斷期限是否相當。
// 回應：200 { data: RepairView }。

export async function GET(_request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  return readRepairResponse(ids.caseId, (tx, caseId, audience) => getRepair(tx, caseId, ids.repairId, audience));
}

export async function PATCH(request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parseDetailsPatch(await readJson(request));
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inHostOrgTx('repair.manage', ids.caseId, async (tx, _rc, grant) => {
    const result = await updateRepairDetails(tx, { caseId: ids.caseId, repairId: ids.repairId, patch: parsed.value, onBehalf: grant.onBehalf });
    return result.ok ? jsonOk({ data: result.view }) : updateFailureResponse(result);
  });
}
