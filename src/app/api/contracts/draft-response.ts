import type { DraftCreateResult } from '@/lib/contracts/create-draft';
import { jsonError, jsonOk } from '@/lib/http';

/** 建立草稿的結果對應成回應。三個建立入口共用：成功 201，被擋下 409，物件不存在回呼叫端指定的「不存在」回應。 */
export function draftCreateResponse(result: DraftCreateResult, notFound: () => Response): Response {
  switch (result.kind) {
    case 'created':
      return jsonOk({ data: { id: result.contractId, case_id: result.caseId, case_kind: result.caseKind } }, { status: 201 });
    case 'property_not_found':
      return notFound();
    case 'refused':
      return jsonError(result.status, result.message, result.code ?? {});
  }
}
