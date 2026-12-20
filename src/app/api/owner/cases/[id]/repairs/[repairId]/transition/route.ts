import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk, readJson } from '@/lib/http';
import { canOwnerHandleRepairs, parseTransition, transitionRepairByOwner } from '@/lib/repairs';
import { idsOf, inOwnerCaseTx, transitionFailureResponse, type RepairRouteCtx } from '@/lib/repairs/route-support';

// 屋主處理修繕：狀態轉移（#1080，ADR-0100 的 2026-12-12 修訂，ADR-0051 決議 10）。
// 代管案件中，業者不能代為處理修繕時，由屋主（出租人）處理（民法第 429 條第 1 項），承租人報修的通知送到屋主，屋主在同一筆修繕紀錄上往前推進。
// 屋主處理：範圍不含修繕、委託無效、範圍含修繕但業者不符代操作條件（ADR-0023 決議 7）。只有委託有效、範圍含修繕、業者符合條件時由業者處理，屋主不能寫。
// 業者不能處理時照舊只能讀。誰處理只有一份判斷：repairHandlerOf（src/lib/access/repair-handler.ts）。
//
// 呼叫者是案件的出租人（lessor 關係），在屋主自己的組織或 party 脈絡。案件在代管業者的組織，所以經 withCaseMemberTx（動作 repair.manage）。
// body 與主辦組織的 POST /api/cases/[id]/repairs/[repairId]/transition 相同：
//   { type: 'start' }                    開始處理。處理者記為屋主
//   { type: 'complete', cost, payer, completedOn?, repairedBy?, advancedBy?, settlementMethod?, settlementOn? }
//                                        完成。必須有費用（整數新台幣元，得為 0）與付款方（lessor、owner、lessee、other）
//   { type: 'cancel', reason? }          取消
// 完成與取消之後整列不得修改。平台只記錄費用與付款方，不付款，不寫鏡像帳。稽核 payload 標示 byOwner。
// 不能處理、不是成員、案件或紀錄不存在：404（與案件不存在逐位元相同）。紀錄是「已轉知屋主」或狀態不能這樣轉：409。完成缺費用或付款方：422。
// 回應：200 { data: RepairView }，沒有內部備註（internalNotes 是 null）。
// 屋主端畫面讀取走既有的 GET /api/cases/[id]/repairs：回應的 meta.canOwnerHandle 決定要不要顯示處理的按鈕。

export async function POST(request: NextRequest, { params }: RepairRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.repairId === '') return caseNotFound();
  return inOwnerCaseTx(ids.caseId, async (rc, target) => {
    // 先確認能處理，再讀本文：不能處理的人不論本文對不對，得到同一個 404
    if (!(await withCaseMemberTx(rc, target, (tx) => canOwnerHandleRepairs(tx)))) return caseNotFound();
    const parsed = parseTransition(await readJson(request));
    if (!parsed.ok) return jsonError(400, parsed.error);
    const result = await withCaseMemberTx(rc, target, (tx) => transitionRepairByOwner(tx, { repairId: ids.repairId, transition: parsed.value }));
    return result.ok ? jsonOk({ data: result.view }) : transitionFailureResponse(result.reason);
  });
}
