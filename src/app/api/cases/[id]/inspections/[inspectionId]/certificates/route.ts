import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { generateCertificate, listCertificates, toCertificateView } from '@/lib/inspection-certificates';
import {
  certificateIdsOf,
  generateFailureResponse,
  inHostOrgTx,
  readCertificateResponse,
  type CertificateListRouteCtx,
} from '@/lib/inspection-certificates/route-support';

// 一筆點交紀錄的點交證明（MIL-138 段二，ADR-0051 決議 1、2、4）。
//
// GET：列出這筆點交紀錄的證明，由新到舊。權限是 inspection_certificate.read。
//   主辦組織的成員看全部。案件成員（別的組織的屋主）走 withCaseMemberTx：出租人關係看全部，
//   承租人與共同承租人只看已送簽的。轉租案件的所有權人讀不到。
// POST：從已確認的點交紀錄產出一列新的證明（狀態 generated）。權限是 inspection_certificate.issue，只有主辦組織的成員。
//   內容是點交紀錄當下的快照，產出之後不隨紀錄改變。同一筆紀錄同時只有一列有效的證明，
//   失效（撤回、拒簽、送簽前作廢）之後才能重新產出新的一列。
//   租賃代管、包租與轉租案件適用。租賃自管案件回 409 not_applicable。
// 回應：GET 200 { data: InspectionCertificateView[] }。POST 201 { data: InspectionCertificateView }。

export async function GET(_request: NextRequest, { params }: CertificateListRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  return readCertificateResponse(ids.caseId, async (tx, audience) =>
    (await listCertificates(tx, ids.caseId, audience, ids.inspectionId)).map(toCertificateView),
  );
}

export async function POST(_request: NextRequest, { params }: CertificateListRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  return inHostOrgTx('inspection_certificate.issue', ids.caseId, async (tx, rc) => {
    const result = await generateCertificate(tx, {
      caseId: ids.caseId,
      inspectionId: ids.inspectionId,
      actorPartyId: rc.partyId,
      now: new Date().toISOString(),
    });
    if (!result.ok) return generateFailureResponse(result.reason);
    return jsonOk({ data: toCertificateView(result.certificate) }, { status: 201 });
  });
}
