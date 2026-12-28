import { NextRequest } from 'next/server';
import { checkAccess } from '@/lib/authorize';
import { listCancellations } from '@/lib/before-start-cancellation/read';
import { proposeBlocker, proposeCancellation } from '@/lib/before-start-cancellation/record';
import { parseReason } from '@/lib/before-start-cancellation/request';
import { cancellationFailureResponse, manageAsHost, orgContext } from '@/lib/before-start-cancellation/route-support';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError, jsonOk } from '@/lib/http';
import { requiredLessees } from '@/lib/inspection-records/repository';
import { readInOrgTx, readJson } from '@/lib/org-route';

// 起租前解除（#1561，規格 #1554）。只有屋主自管的租賃案件。
//
// GET：主辦組織看全部的解除與現在能不能送出。blockedReason 是不能送出的原因（代碼）。tenants 是必須簽名的每一位。
// POST：送出。內容是 { reason }。之後雙方在紙上簽名，再由 paper-consent 上傳。
//   期限是送出後 7 天，或起租日前一天，先到者（那一天結束時失效）。
// 沒有權限、別的組織與案件不存在，回應相同（404）。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const rc = await orgContext();
  if (rc instanceof Response) return rc;
  const found = await readInOrgTx(async (tx) => {
    const check = await checkAccess(tx, 'before_start_cancellation.read', { type: 'case', id: caseId });
    if (!check.allowed || check.grant.via !== 'host_org') return null;
    const canManage = (await checkAccess(tx, 'before_start_cancellation.manage', { type: 'case', id: caseId })).allowed;
    const blockedReason = await proposeBlocker(tx, caseId);
    const cancellations = await listCancellations(tx, caseId);
    return {
      canPropose: canManage && blockedReason === null,
      blockedReason,
      canRecord: canManage && cancellations.some((c) => c.status === 'pending'),
      tenants: (await requiredLessees(tx, caseId)).map((t) => ({ partyId: t.partyId, name: t.name, relation: t.relation })),
      cancellations,
    };
  });
  if (!found.ok) return found.response;
  return found.value ? jsonOk({ data: found.value }) : caseNotFound();
}

export async function POST(request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const rc = await orgContext();
  if (rc instanceof Response) return rc;
  const reason = parseReason(await readJson(request));
  if (!reason.ok) return jsonError(reason.status, reason.message);
  const result = await manageAsHost(rc, caseId, (tx) => proposeCancellation(tx, { caseId, reason: reason.value, actorPartyId: rc.partyId }));
  if (result instanceof Response) return result;
  return result.ok ? jsonOk({ data: result.cancellation }, { status: 201 }) : cancellationFailureResponse(result.failure);
}
