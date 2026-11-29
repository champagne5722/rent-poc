import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { findCertificate } from '@/lib/inspection-certificates';
import { generateCertificatePdf, INSPECTION_KIND_TEXT, CERTIFICATE_TITLE } from '@/lib/inspection-certificates/pdf';
import { certificateIdsOf, certificateNotFound, pdfResponse, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { loadCertificateSendFacts, previewCertificatePdfInput } from '@/lib/inspection-certificates/send';
import { readInOrgTx } from '@/lib/org-route';

// 點交證明的 PDF 預覽（MIL-138 段二決定 9）：尚未送簽的證明，按內容快照產出。專任管理人員的姓名與執業主體留底線。
// 權限是 inspection_certificate.read，只有主辦組織的成員（別的組織的案件成員沒有預覽）。
// 已送簽的證明內容以簽署中與簽署完成的文件為準：簽署中用送簽時的 PDF，完成後下載 signed-pdf。這裡回 409。
// 回應：200 application/pdf。

export async function GET(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const read = await readInOrgTx(async (tx) => {
    const grant = await authorize(tx, 'inspection_certificate.read', { type: 'case', id: ids.caseId });
    if (grant.via !== 'host_org') return { kind: 'not_host' as const };
    const certificate = await findCertificate(tx, ids.caseId, ids.certificateId, 'lessor');
    if (!certificate || certificate.inspectionId !== ids.inspectionId) return { kind: 'not_found' as const };
    return { kind: 'loaded' as const, certificate, loaded: await loadCertificateSendFacts(tx, certificate) };
  });
  if (!read.ok) return read.response;
  if (read.value.kind === 'not_host') return caseNotFound();
  if (read.value.kind === 'not_found') return certificateNotFound();
  const { certificate, loaded } = read.value;
  if (certificate.state !== 'generated') {
    return jsonError(409, '只有尚未送簽的點交證明能預覽。已送簽的證明請下載已簽文件', 'wrong_state');
  }
  if (!loaded.ok) return jsonError(409, '案件目前沒有可以預覽的點交證明版面', loaded.reason);
  const input = previewCertificatePdfInput(loaded.facts);
  if (!input) return jsonError(409, '案件目前沒有可以預覽的點交證明版面', 'not_applicable');
  const { pdf } = await generateCertificatePdf({ content: certificate.content, ...input });
  return pdfResponse(pdf, `${CERTIFICATE_TITLE}（${INSPECTION_KIND_TEXT[certificate.kind]}）預覽.pdf`);
}
