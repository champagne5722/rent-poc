import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { discardCertificate, findCertificate, type CertificateState } from '@/lib/inspection-certificates';
import {
  certificateIdsOf,
  certificateNotFound,
  discardFailureResponse,
  inHostOrgTx,
  type CertificateRouteCtx,
} from '@/lib/inspection-certificates/route-support';
import { certificateSubject, signing, signingErrorResponse } from '@/lib/signing-module';

// 撤回或作廢點交證明（MIL-138 段二決定 7）。權限是 inspection_certificate.issue，只有主辦組織的成員。
// 案件狀態不擋：案件已經進入下一個狀態時，簽署中的證明仍要能撤回。代管案件的委託必須有效（#1676），範圍含點交，業者資格也符合（#1693）。
// - 簽署中：向簽署服務商撤回。撤回事件到達時，證明標成失效（lapsed，原因 voided），之後得重新產出。
// - 已產出、尚未送簽：直接作廢（lapsed，原因 discarded），之後得重新產出。
// - 已完成或已失效：409。
// 回應：200 { data: { id, state } }。

export async function POST(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();

  // 權限與狀態在同一個交易檢查。簽署模組自己開交易並呼叫外部服務，所以撤回要等這個交易結束
  const seen: { state: CertificateState | null } = { state: null };
  const response = await inHostOrgTx(
    'inspection_certificate.issue',
    ids.caseId,
    async (tx) => {
      const found = await findCertificate(tx, ids.caseId, ids.certificateId, 'lessor', true);
      if (!found || found.inspectionId !== ids.inspectionId) return certificateNotFound();
      seen.state = found.state;
      if (found.state !== 'generated') return jsonOk({ ok: true });
      const result = await discardCertificate(tx, { caseId: ids.caseId, certificateId: ids.certificateId });
      return result.ok ? jsonOk({ data: { id: ids.certificateId, state: 'lapsed' } }) : discardFailureResponse(result.reason);
    },
    { ignoreCaseState: true },
  );
  if (seen.state === null || seen.state === 'generated') return response;
  if (seen.state !== 'signing') return discardFailureResponse('wrong_state');

  try {
    await signing.voidTask(certificateSubject(ids.certificateId));
    return jsonOk({ data: { id: ids.certificateId, state: 'lapsed' } });
  } catch (e) {
    return signingErrorResponse(e, '撤回失敗');
  }
}
