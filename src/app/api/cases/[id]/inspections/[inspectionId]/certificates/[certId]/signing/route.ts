import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { certificateIdsOf, refuseUnlessSigningAccess, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { certificateSubject, signing, signingErrorResponse } from '@/lib/signing-module';

// 點交證明的簽署進度（MIL-267）：畫面用它決定要顯示「取得簽署連結」還是 mock 模式的模擬簽署按鈕。
// 權限是 inspection_certificate.issue，與送簽、撤回相同，案件狀態不擋。
// 回應：200 { data: { mode: 'mock' | 'live', currentSigner: { role, name } | null, pendingCount } }。
// 不回簽署人的 email：email 只在取得簽署連結時給。尚未送簽沒有簽署任務，currentSigner 是 null，pendingCount 是 0。

export async function GET(_request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const refused = await refuseUnlessSigningAccess(ids);
  if (refused) return refused;
  try {
    const [mode, progress] = await Promise.all([signing.mode(), signing.getProgress(certificateSubject(ids.certificateId))]);
    const current = progress?.currentSigner ?? null;
    return jsonOk({
      data: {
        mode,
        currentSigner: current ? { role: current.role, name: current.name } : null,
        pendingCount: progress ? progress.signers.filter((s) => s.status === 'pending').length : 0,
      },
    });
  } catch (e) {
    return signingErrorResponse(e, '讀取簽署進度失敗');
  }
}
