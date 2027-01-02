import { NextRequest } from 'next/server';
import { checkAccess } from '@/lib/authorize';
import { cancellationEvidenceRef } from '@/lib/before-start-cancellation/read';
import { cancellationIdsOf, orgContext, type CancellationCtx } from '@/lib/before-start-cancellation/route-support';
import { openSettlementEvidence } from '@/lib/case-settlement';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 下載起租前解除的雙方簽名掃描檔（#1561）。只有主辦組織。讀檔在交易外，讀完核對 SHA-256。

export async function GET(_request: NextRequest, { params }: CancellationCtx) {
  const ids = await cancellationIdsOf(params);
  if (!ids) return caseNotFound();
  const rc = await orgContext();
  if (rc instanceof Response) return rc;
  const found = await readInOrgTx(async (tx) => {
    const check = await checkAccess(tx, 'before_start_cancellation.read', { type: 'case', id: ids.caseId });
    return check.allowed && check.grant.via === 'host_org' ? cancellationEvidenceRef(tx, ids.caseId, ids.cancellationId) : null;
  });
  if (!found.ok) return found.response;
  const ref = found.value;
  if (!ref) return caseNotFound();

  const opened = await openSettlementEvidence(ref);
  switch (opened.status) {
    case 'ok':
      return new Response(new Uint8Array(opened.bytes), {
        headers: {
          'content-type': ref.contentType,
          'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(ref.fileName)}`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
        },
      });
    case 'file_missing':
      return jsonError(404, '掃描檔已遺失', 'file_missing');
    case 'file_corrupted':
      return jsonError(409, '掃描檔的內容與記錄時不同，已拒絕下載', 'file_corrupted');
  }
}
