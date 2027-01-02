import { NextRequest } from 'next/server';
import { bindAccessContext, checkAccess, membershipLostResponse } from '@/lib/authorize';
import { getCase } from '@/lib/case-store';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { createRenewalCaseDraft } from '@/lib/contracts/create-draft';
import { requestContext } from '@/lib/current-request-context';
import { jsonError, jsonOk } from '@/lib/http';
import { withTx } from '@/lib/pg/database';
import { Unauthenticated, toDbContext } from '@/lib/request-context';

// 屋主對生效中的租賃自管案件續約（#1473，規格 #1471）。開一件新的租賃自管案件與一份租賃契約草稿，新案件記下續約自這一件案件。
// 這是「接續」，不是前提：來源案件之後結案，續約案件照常進行。
//
// 請求：POST，不讀請求內容。來源案件是路徑上的 `[id]`。能不能續約由伺服端判斷，呼叫端不能傳入結果。
// 權限：讀得到來源案件（`case.read_summary`），而且和「從物件建立契約草稿」同一個動作（`contract.draft_send`，對象是來源案件的物件）。
// 回應：
//   201 `{ data: { case_id, contract_id, source_case_id } }`：新案件與新草稿的編號。
//   404 案件不存在：別的組織的案件、不存在的案件、格式錯誤、不是租賃自管的案件（代管、包租、轉租與委託）、沒有權限，回應逐位元相同。
//   409 `case_not_in_force`：來源案件不是生效中，或沒有已簽完的租賃契約。
//   409 `renewal_exists`：來源案件已有進行中的續約案件（狀態不是已放棄，也不是已結案）。續約案件被放棄或結案之後，得再續約。
//   409 `renewal_lessor_left`：來源案件的出租人已經離開組織。不用他的名義與 Email 建立新合約（#1783）。
//   409 `property_not_verified` 與物件已封存：沿用建立案件既有的擋下與原因碼。
// 被擋下時沒有任何寫入。同一件來源案件的兩個請求同時到達時，寫入前先鎖住來源案件，只有一個成功。
// 來源案件與來源契約不改寫。草稿以新草稿為底，再帶入上一份合約的值（#1474，renewal-draft.ts）；起日在存檔當天不晚於來源案件迄日時由伺服端鎖定。
export async function POST(request: NextRequest, ctx: CaseRouteCtx): Promise<Response> {
  return post(request, ctx).catch(membershipLostResponse);
}

async function post(_request: NextRequest, { params }: CaseRouteCtx): Promise<Response> {
  const sourceCaseId = await caseIdOf(params);
  if (!sourceCaseId) return caseNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  // 沒有組織身分的人（承租人、屋主的個人身分、營運者）不可能是主辦組織的成員，與案件不存在相同
  if (rc.kind !== 'org') return caseNotFound();
  const org = rc;
  return withTx(toDbContext(org), async (tx) => {
    bindAccessContext(tx, org);
    // 續約會在來源案件寫關係與事件，所以檢查讀取權限時就鎖住它的經手紀錄
    if (!(await checkAccess(tx, 'case.read_summary', { type: 'case', id: sourceCaseId }, { forWrite: true })).allowed) return caseNotFound();
    const source = await getCase(tx, sourceCaseId);
    if (!source || source.orgId !== org.orgId || source.caseKind !== 'lease' || source.businessType !== 'self_managed' || !source.propertyId) return caseNotFound();
    // 和「從物件建立契約草稿」同一個動作與同一批人（admin、staff）。拒絕時回應與案件不存在相同
    if (!(await checkAccess(tx, 'contract.draft_send', { type: 'property', id: source.propertyId })).allowed) return caseNotFound();
    const result = await createRenewalCaseDraft(tx, { orgId: org.orgId, partyId: org.partyId, hasPracticeEntity: org.hasPracticeEntity }, { sourceCaseId });
    switch (result.kind) {
      case 'created':
        return jsonOk({ data: { case_id: result.caseId, contract_id: result.contractId, source_case_id: sourceCaseId } }, { status: 201 });
      case 'property_not_found':
        return caseNotFound();
      case 'refused':
        return jsonError(result.status, result.message, result.code ?? {});
    }
  });
}
