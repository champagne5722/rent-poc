import { NextRequest } from 'next/server';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonOk } from '@/lib/http';
import { certificateIdsOf, refuseUnlessSigningAccess, type CertificateRouteCtx } from '@/lib/inspection-certificates/route-support';
import { certificateSubject, signing, signingErrorResponse } from '@/lib/signing-module';

// 點交證明的簽署連結現查（MIL-267，見 GLOSSARY.md「簽署連結」）：email 沒收到時的備案，與合約的 sign-link 同一套簽署模組。
// 向簽署服務商要當前簽署人的連結，簽完導回案件頁。
// 權限是 inspection_certificate.issue：簽署連結能代簽，視同寫入，唯讀角色與承租人不得取得。案件狀態不擋。
// 沒有真實簽署任務的環境沒有簽署連結，簽署模組回 409，畫面照取得連結失敗的回饋顯示。尚未送簽沒有當前簽署人，簽署模組回 409。
// 回應：200 { data: { role, name, email, signLink } }。

export async function GET(request: NextRequest, { params }: CertificateRouteCtx) {
  const ids = await certificateIdsOf(params);
  if (!ids) return caseNotFound();
  const refused = await refuseUnlessSigningAccess(ids);
  if (refused) return refused;
  // standalone 在反向代理後方時，request.url 的 origin 是 0.0.0.0:<port>，所以部署環境必須設定 APP_ORIGIN
  const origin = process.env.APP_ORIGIN ?? new URL(request.url).origin;
  try {
    const { signer, url } = await signing.getSignLink(certificateSubject(ids.certificateId), `${origin}/cases/${ids.caseId}`);
    return jsonOk({ data: { role: signer.role, name: signer.name, email: signer.email, signLink: url } });
  } catch (e) {
    return signingErrorResponse(e, '取得簽署連結失敗');
  }
}
