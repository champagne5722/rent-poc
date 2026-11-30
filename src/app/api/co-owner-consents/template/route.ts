import { CURRENT_CONSENT_TEMPLATE_VERSION } from '@/lib/co-owner-consent/review';
import { CONSENT_TEMPLATE_FILE_NAME } from '@/lib/co-owner-consent/template';
import { generateConsentTemplatePdf } from '@/lib/co-owner-consent/template-pdf';
import { authorizeOnly } from '@/lib/org-route';
import { requestContext } from '@/lib/current-request-context';
import { jsonError } from '@/lib/http';
import { Unauthenticated } from '@/lib/request-context';

// 下載共有人同意書的平台範本（MIL-269）。回應：200 application/pdf，是現行版本的範本，檔名帶版本。
// 範本沒有任何個人資料，內容不隨組織、合約或申請變，所以不分案件。權限與上傳同意書相同（動作 co_owner_consent.template：組織的 admin 與 staff）。
// 屋主的租賃合約草稿與委託管理、住宅包租的申請頁，面板上的下載連結都指向這裡。

/** 檔名可能含中文：ASCII 備援加 RFC 5987 的 UTF-8 檔名，瀏覽器優先用後者。 */
function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}

export async function GET(): Promise<Response> {
  try {
    const rc = await requestContext();
    if (rc.kind !== 'org') return jsonError(403, '此操作需要組織身分');
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  const denied = await authorizeOnly('co_owner_consent.template', { type: 'org' });
  if (denied) return denied;
  const pdf = await generateConsentTemplatePdf(CURRENT_CONSENT_TEMPLATE_VERSION);
  return new Response(new Uint8Array(pdf), {
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': contentDisposition(CONSENT_TEMPLATE_FILE_NAME(CURRENT_CONSENT_TEMPLATE_VERSION)),
      'cache-control': 'private, no-store',
      'x-content-type-options': 'nosniff',
    },
  });
}
