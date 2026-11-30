import { NextRequest } from 'next/server';
import { openConsentFileFlow } from '@/lib/co-owner-consent';
import { guardRequestConsent, requestConsentNotFound, validRequestConsentIds, type RequestConsentItemCtx } from '@/lib/co-owner-consent/request-route';
import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';

/**
 * 開啟同意書原檔（MIL-227 資料段二丙）。只有申請的屋主組織的 admin 與 staff；平台營運者走審核台的路徑。
 * 資料庫函式在同交易寫稽核事件（vault.read），事件寫入後才讀檔。每次開啟各寫一筆。
 * 檔案只能是 PDF、PNG、JPEG（上傳時以內容驗證過），加 nosniff 與 no-store。
 * 別人的申請、不屬於這個申請與租賃單位的同意書、已撤下的同意書、業者的呼叫與不存在的同意書，回應逐位元相同（404）。
 */
export async function GET(_request: NextRequest, { params }: RequestConsentItemCtx) {
  const ids = await params;
  if (!validRequestConsentIds(ids)) return requestConsentNotFound();
  const guard = await guardRequestConsent('co_owner_consent.read_file', { requestId: ids.id, unitId: ids.unitId, consentId: ids.consentId });
  if (!guard.ok) return guard.response;

  const result = await openConsentFileFlow(guard.actor, ids.consentId, { store: getFileStore('general') });
  switch (result.status) {
    case 'ok':
      return new Response(Buffer.from(result.bytes), {
        headers: {
          'content-type': result.contentType,
          'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(result.fileName)}`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'no-store',
        },
      });
    case 'not_found':
      return requestConsentNotFound();
    case 'file_missing':
      return jsonError(404, '同意書的檔案已遺失，請撤下後重新上傳');
    case 'file_corrupted':
      return jsonError(409, '同意書的內容與登記時不同，已拒絕開啟');
  }
}
