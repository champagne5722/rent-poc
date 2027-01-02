import { NextRequest } from 'next/server';
import { endCancellation } from '@/lib/before-start-cancellation/record';
import { cancellationFailureResponse, cancellationIdsOf, manageAsHost, orgContext, type CancellationCtx } from '@/lib/before-start-cancellation/route-support';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';

// 起租前解除：承租人不同意，由主辦組織登記（#1561）。這一份結束，契約不變，之後得重新送出。

export async function POST(_request: NextRequest, { params }: CancellationCtx) {
  const ids = await cancellationIdsOf(params);
  if (!ids) return caseNotFound();
  const rc = await orgContext();
  if (rc instanceof Response) return rc;
  const result = await manageAsHost(rc, ids.caseId, (tx) => endCancellation(tx, { ...ids, status: 'declined', actorPartyId: rc.partyId }));
  if (result instanceof Response) return result;
  return result.ok ? jsonOk({ data: result.cancellation }) : cancellationFailureResponse(result.failure);
}
