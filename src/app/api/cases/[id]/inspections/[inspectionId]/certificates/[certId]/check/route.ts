import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk, readJson } from '@/lib/http';
import { parsePractitionerInput, prepareCertificateSend } from '@/lib/inspection-certificates/send-flow';
import { certificateIdsOf, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { signerRoleTitle } from '@/lib/labels';
import { contractTypeForCaseKind } from '@/lib/contract-types';

// 送簽前檢查，不送簽（MIL-138 段二決定 4）。畫面在按下送簽之前用它列出缺少專任管理人員等原因。
// 權限是 inspection_certificate.issue，只有主辦組織的成員。
// body（選填）：{ practitioner?: { entityId, practitionerId, partySignerId? } }。沒有帶時沿用合約上的專任管理人員指派。
// 回應：200 { data: { ok, reasons, notices, signers } }。reasons 一次列完全部原因。
// signers 是通過時的簽署順序：{ role, title, name }，不含 email。

export async function POST(request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const parsed = parsePractitionerInput(await readJson(request));
  if (!parsed.ok) return parsed.response;
  const prepared = await prepareCertificateSend(ids, parsed.value);
  if (!prepared.ok) return prepared.response;
  const { certificate, evaluation, facts } = prepared;
  const sendable = certificate.state === 'generated';
  if (!evaluation.ok) {
    return jsonOk({ data: { ok: false, sendable, reasons: evaluation.reasons, notices: [], signers: [] } });
  }
  const titleType = contractTypeForCaseKind(facts.kase.caseKind);
  return jsonOk({
    data: {
      ok: sendable,
      sendable,
      reasons: sendable ? [] : [{ code: 'wrong_state', message: '只有尚未送簽的點交證明能送簽' }],
      notices: evaluation.notices,
      signers: evaluation.signers.map((s) => ({ role: s.role, title: signerRoleTitle(s.role, titleType), name: s.name })),
    },
  });
}
