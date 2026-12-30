import { NextRequest } from 'next/server';
import { openConsentFileFlow } from '@/lib/co-owner-consent';
import { contractIdOf, contractNotFound } from '@/lib/contracts/route';
import { requestContext } from '@/lib/current-request-context';
import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import { authorizeOnly } from '@/lib/org-route';
import { isUlid } from '@/lib/pg/ulid';
import { Unauthenticated } from '@/lib/request-context';

type Ctx = { params: Promise<{ id: string; consentId: string }> };

/**
 * 開啟同意書原檔（MIL-227）。只有上傳者組織的 admin 與 staff；平台營運者走審核台的路徑（資料段二）。
 * 資料庫函式在同交易寫稽核事件（vault.read），事件寫入後才讀檔。每次開啟各寫一筆。
 * 檔案只能是 PDF、PNG、JPEG（上傳時以內容驗證過），加 nosniff 與 no-store。
 * 別的組織的同意書、同物件其他共有人的同意書、已撤下的同意書與不存在的同意書，回應逐位元相同（404）。
 */
export async function GET(_request: NextRequest, { params }: Ctx) {
  const { id: rawId, consentId } = await params;
  const id = await contractIdOf(Promise.resolve({ id: rawId }));
  if (!id || !isUlid(consentId)) return contractNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org') return jsonError(403, '此操作需要組織身分');
  const denied = await authorizeOnly('co_owner_consent.read_file', { type: 'contract', id });
  if (denied) return denied;

  const result = await openConsentFileFlow({ orgId: rc.orgId, partyId: rc.partyId, role: rc.role }, consentId, { store: getFileStore('general') });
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
      return contractNotFound();
    case 'file_missing':
      return jsonError(404, '同意書的檔案已遺失，請撤下後重新上傳');
    case 'file_corrupted':
      return jsonError(409, '同意書的內容與登記時不同，已拒絕開啟');
  }
}
