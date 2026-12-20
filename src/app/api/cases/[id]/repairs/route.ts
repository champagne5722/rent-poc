import { NextRequest } from 'next/server';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { createRepair, listRepairs, parseReportInput } from '@/lib/repairs';
import { createFailureResponse, inHostOrgTx, readRepairResponse } from '@/lib/repairs/route-support';

// 案件的修繕紀錄（MIL-133，ADR-0051 決議 10）。平台只記錄，不判斷期限是否相當，不判斷費用該由誰負擔。
//
// GET：列出案件的修繕紀錄與「已轉知屋主」的紀錄（含照片清單），新的在前。權限是 repair.read。
//   主辦組織的成員看全部（含內部備註）。案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係看不到內部備註（只給主辦組織），
//   承租人關係看不到內部備註，也看不到費用、付款方、墊付人、償還方式與日期（付款方或墊付人是承租人時例外，民法第 430 條）。
//   annexRows：合約凍結的設備附件列（序號、名稱、數量、修繕責任），登錄時選對應設備用。
//   meta：{ canManage, canForward, canOwnerHandle }，畫面靠它決定顯示哪些寫入的控制項。canOwnerHandle 是屋主能不能處理（代管案件、委託範圍不含修繕，#1080），處理走 POST /api/owner/cases/[id]/repairs/[repairId]/transition。
// POST：主辦組織登錄一筆修繕紀錄（例如承租人用電話報修）。權限是 repair.manage，只有主辦組織的成員。
//   自管由出租人，包租與轉租由主辦的包租業者。代管案件要委託範圍含修繕，代管業者才能處理。
//   body：{ description, location?, annexRowNo?, channel?, reportedOn?, reporterPartyId? }。
//   annexRowNo 是合約凍結的設備附件列序號（0 起算），建立時快照那一列，畫面顯示該列的修繕責任。
//   委託管理案件回 409 not_applicable。
// 回應：GET 200 { data: RepairView[], annexRows: RepairAnnexRow[], meta: { canManage, canForward, canOwnerHandle } }。POST 201 { data: RepairView }。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return readRepairResponse(caseId, (tx, id, audience) => listRepairs(tx, id, audience), { list: true });
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const parsed = parseReportInput(await readJson(request), true);
  if (!parsed.ok) return jsonError(400, parsed.error);

  return inHostOrgTx('repair.manage', caseId, async (tx, rc, grant) => {
    const result = await createRepair(tx, { caseId, actorPartyId: rc.partyId, report: parsed.value, onBehalf: grant.onBehalf });
    if (!result.ok) return createFailureResponse(result.reason);
    return jsonOk({ data: result.view }, { status: 201 });
  });
}
