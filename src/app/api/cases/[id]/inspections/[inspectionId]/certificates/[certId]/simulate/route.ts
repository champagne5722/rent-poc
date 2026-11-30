import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk, readJson } from '@/lib/http';
import { certificateIdsOf, refuseUnlessSigningAccess, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { certificateSubject, signing, signingErrorResponse } from '@/lib/signing-module';

// 僅 mock 模式可用：模擬點交證明的簽署事件（MIL-267）。與合約的 /api/mock/advance 走同一個 simulateEvent，
// 與真 webhook 走同一套轉移邏輯。live 模式的 403 由簽署模組回覆，所以 body 解析失敗時，這裡不回錯誤。
// 權限是 inspection_certificate.issue，案件狀態不擋。
// body：{ event: 'signed' | 'completed' | 'declined', reason?: string }。
// 回應：200 { data: { id, status } }，status 是簽署標的的狀態。

export async function POST(request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const body = (await readJson(request)) as { event?: unknown; reason?: unknown } | null;
  const refused = await refuseUnlessSigningAccess(ids);
  if (refused) return refused;
  try {
    const { status } = await signing.simulateEvent(certificateSubject(ids.certificateId), body?.event, body?.reason);
    return jsonOk({ data: { id: ids.certificateId, status } });
  } catch (e) {
    return signingErrorResponse(e, '模擬簽署事件失敗');
  }
}
