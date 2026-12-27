import { NextRequest } from 'next/server';
import { checkAccess, Forbidden } from '@/lib/authorize';
import { openSettlementEvidence } from '@/lib/case-settlement';
import { withCaseMemberTx } from '@/lib/case-store';
import { caseIdOf, caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { noticeEvidenceRef, type EvidenceRef } from '@/lib/termination-notices/read';
import { memberContext } from '@/lib/termination-notices/route-support';

// 下載終止通知的證明檔（#1603）。只有主辦組織，與記下這一筆的屋主本人。
// 契約另一方讀得到通知的種類、日期與原因，讀不到證明檔。沒有權限、別的組織與不存在，回應相同（404）。
// 讀檔在交易外，讀完核對 SHA-256。

interface Ctx {
  params: Promise<{ id: string; noticeId: string }>;
}

export async function GET(_request: NextRequest, { params }: Ctx) {
  const caseId = await caseIdOf(params);
  const { noticeId } = await params;
  if (!caseId || !isUlid(noticeId)) return caseNotFound();
  const rc = await memberContext();
  if (rc instanceof Response) return rc;

  let ref: EvidenceRef | null = null;
  let isHost = false;
  if (rc.kind === 'org') {
    const found = await readInOrgTx(async (tx) => {
      const check = await checkAccess(tx, 'termination_notice.read', { type: 'case', id: caseId });
      if (!check.allowed || check.grant.via !== 'host_org') return { host: false, ref: null };
      return { host: true, ref: await noticeEvidenceRef(tx, caseId, noticeId) };
    });
    if (!found.ok) return found.response;
    ({ host: isHost, ref } = found.value);
  }
  if (!isHost) {
    try {
      ref = await withCaseMemberTx(rc, { caseId, action: 'termination_notice.read' }, (tx) => noticeEvidenceRef(tx, caseId, noticeId, rc.partyId));
    } catch (error) {
      if (!(error instanceof Forbidden)) throw error;
    }
  }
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
      return jsonError(404, '證明檔已遺失', 'file_missing');
    case 'file_corrupted':
      return jsonError(409, '證明檔的內容與記錄時不同，已拒絕下載', 'file_corrupted');
  }
}
