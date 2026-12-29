import { NextRequest } from 'next/server';
import { authorize, Forbidden, forbiddenResponse } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { requestContext } from '@/lib/current-request-context';
import { findCertificate } from '@/lib/inspection-certificates';
import { certificateIdsOf, certificateNotFound, memberSignedPdfResponse, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { readInOrgTx } from '@/lib/org-route';
import { certificateSubject, signedFileResponse } from '@/lib/signing-module';

// 下載已簽點交證明（MIL-138 段二決定 10）。權限是 inspection_certificate.read。
// - 主辦組織的成員：回簽署完成時保存的 PDF，沒保存到就當場向簽署服務商補抓一次。mock 模式回送簽時的 PDF 充當示意。
// - 其他案件成員（別的組織的屋主）：只有這一份的簽署人可以。經 withCaseMemberTx 讀 FileStore，核對 SHA-256，不補抓。轉租案件的所有權人讀不到。
// 證明不屬於這筆點交紀錄、不存在、不是簽署人與沒有權限，是同一個 404。尚未完成簽署回 409。

export async function GET(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const read = await readInOrgTx(async (tx) => {
    const grant = await authorize(tx, 'inspection_certificate.read', { type: 'case', id: ids.caseId });
    if (grant.via !== 'host_org') return { via: grant.via, belongs: true };
    const found = await findCertificate(tx, ids.caseId, ids.certificateId, 'lessor');
    return { via: grant.via, belongs: Boolean(found && found.inspectionId === ids.inspectionId) };
  });
  if (!read.ok) return read.response;
  if (!read.value.belongs) return certificateNotFound();
  if (read.value.via === 'host_org') return signedFileResponse(certificateSubject(ids.certificateId), 'signed_pdf');
  const rc = await requestContext();
  if (rc.kind === 'operator') return caseNotFound();
  try {
    return await memberSignedPdfResponse(rc, ids.caseId, ids.certificateId);
  } catch (error) {
    if (error instanceof Forbidden) return forbiddenResponse(error);
    throw error;
  }
}
