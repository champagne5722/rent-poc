import { NextRequest } from 'next/server';
import { withCaseMemberTx } from '@/lib/case-store';
import { jsonOk } from '@/lib/http';
import { certificateViewer, listCertificates } from '@/lib/inspection-certificates';
import { caseIdOf, caseNotFound, inTenantContext, type CaseRouteCtx } from '@/lib/tenant/route';

// 承租人讀案件的點交證明（MIL-138 段二決定 10）。成員資格與案件狀態由 withCaseMemberTx 檢查
// （動作 inspection_certificate.read，結案後仍可讀）。承租人與共同承租人只讀得到已送簽的證明，
// 讀不到出租人還沒送簽或送簽前作廢的。canDownload 只有那一份的簽署人是 true（#1783）。出租人、屋主等關係的 party 不得從這裡讀（回 404）。
// 回應：200 { data: InspectionCertificateView[] }，由新到舊。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  return inTenantContext(async (rc) => {
    const data = await withCaseMemberTx(rc, { caseId, action: 'inspection_certificate.read' }, async (tx) => {
      // 承租人端只服務承租人與共同承租人，其他關係的 party 有自己的畫面
      if (!tx.relations.some((r) => r === 'lessee' || r === 'co_lessee')) return null;
      return (await listCertificates(tx, tx.caseId, 'lessee')).map(await certificateViewer(tx));
    });
    return data === null ? caseNotFound() : jsonOk({ data });
  });
}
