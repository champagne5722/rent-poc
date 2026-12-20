import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { recordOnSiteConfirmation } from '@/lib/inspection-records';
import { idsOf, inHostOrgTx, recordNotFound, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';
import { isUlid } from '@/lib/pg/ulid';

// 記錄現場確認（#1035，規格 #1028 的 R6，ADR-0100 決議 5）。承租人在現場當面確認點交紀錄時，出租方或主辦組織代為記錄，不經點交確認連結。
// 權限是 inspection.record，只有主辦組織的成員（代管案件的業者要委託範圍含點交）。承租人沒有這條路徑。不限案件種類：自管、代管、包租與轉租都適用。
// body（選填）：{ partyId }，是這次現場確認的承租人。案件只有一位承租人時省略。有多位承租人時必須指定，逐位記錄。
// 紀錄必須在待承租人確認（草稿與已確認回 409 invalid_transition）。確認列記下方式 on_site 與記錄的人，稽核動作 inspection.confirm_on_site。
// 全部承租人都確認後，紀錄進入已確認。退租點交完成後案件是否進 settling 照 R11：自管是雙方確認，代管、包租與轉租要等點交證明完成簽章，
// 所以這時回應的 caseAdvanced 是 false。
// 已經記錄過的承租人再記一次不報錯（200，alreadyConfirmed 為真）。
// 回應：200 { data: { view: InspectionView, alreadyConfirmed, completed, caseAdvanced } }。view.confirmations[].method 是 link 或 on_site。
// 本文不是合法的 JSON 回 400。
// 錯誤：400 party_required（多位承租人沒指定）、400 not_a_lessee（指定的人不是案件目前的承租人或格式不合）、404 紀錄不存在、409 invalid_transition。

export async function POST(request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids || ids.inspectionId === '') return caseNotFound();

  // body 可以省略。有 body 時只收 partyId 一個欄位
  const text = await request.text();
  let raw: unknown;
  if (text.trim() !== '') {
    try {
      raw = JSON.parse(text);
    } catch {
      return jsonError(400, '本文不是合法的 JSON');
    }
  }
  let partyId: string | undefined;
  if (raw !== undefined && raw !== null) {
    if (typeof raw !== 'object' || Array.isArray(raw)) return jsonError(400, '本文必須是 JSON 物件');
    const value = (raw as { partyId?: unknown }).partyId;
    if (value !== undefined) {
      if (typeof value !== 'string' || !isUlid(value)) return jsonError(400, '指定的人不是這個案件的承租人', 'not_a_lessee');
      partyId = value;
    }
  }

  return inHostOrgTx('inspection.record', ids.caseId, async (tx, rc) => {
    const result = await recordOnSiteConfirmation(tx, {
      caseId: ids.caseId,
      recordId: ids.inspectionId,
      recordedByPartyId: rc.partyId,
      ...(partyId ? { lesseePartyId: partyId } : {}),
    });
    if (result.ok) {
      return jsonOk({ data: { view: result.view, alreadyConfirmed: result.alreadyConfirmed, completed: result.completed, caseAdvanced: result.advance?.advanced === true } });
    }
    switch (result.reason) {
      case 'not_found':
        return recordNotFound();
      case 'party_required':
        return jsonError(400, '案件有多位承租人，請指定這次是哪一位承租人現場確認', 'party_required');
      case 'not_a_lessee':
        return jsonError(400, '指定的人不是這個案件的承租人', 'not_a_lessee');
      case 'invalid_transition':
        return jsonError(409, '這份點交紀錄現在不能記錄現場確認', 'invalid_transition');
    }
  });
}
