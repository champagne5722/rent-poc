import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { findCertificate, toCertificateView } from '@/lib/inspection-certificates';
import { certificateIdsOf, readCertificateResponse, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';

// 讀一列點交證明（MIL-138 段二）。權限與列表相同。找不到、不屬於這筆點交紀錄、承租人讀還沒送簽的，都是同一個 404。
// 回應：200 { data: InspectionCertificateView }。

export async function GET(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  return readCertificateResponse(ids.caseId, async (tx, audience) => {
    const found = await findCertificate(tx, ids.caseId, ids.certificateId, audience);
    return found && found.inspectionId === ids.inspectionId ? toCertificateView(found) : null;
  });
}
