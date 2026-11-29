import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import { openCoOwnerConsentFileFlow } from '@/lib/ownership/co-owner-desk';
import { requireOwnershipOperator } from '@/lib/ownership/operator';
import { isUlid } from '@/lib/pg/ulid';

type Ctx = { params: Promise<{ id: string }> };

/**
 * 營運者開啟共有人同意書原檔（MIL-227 資料段二甲）。只有平台營運者。
 * 資料庫函式 org.read_co_owner_consent_file 在登錄方組織的鏈寫稽核事件（vault.read，行為者是營運者），事件寫入後才讀檔。每次開啟各寫一筆。
 * 已撤下的同意書讀不到。檔案只能是 PDF、PNG、JPEG（上傳時以內容驗證過），加 nosniff 與 no-store。
 */
export async function GET(_request: Request, { params }: Ctx): Promise<Response> {
  const { id } = await params;
  if (!isUlid(id)) return jsonError(404, '審核項目不存在');
  const operator = await requireOwnershipOperator();
  if (!operator.ok) return operator.response;
  const result = await openCoOwnerConsentFileFlow(operator.runs, id, getFileStore('general'));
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
      return jsonError(404, '同意書不存在');
    case 'file_missing':
      return jsonError(404, '同意書的檔案已遺失，請通知屋主重新上傳');
    case 'file_corrupted':
      return jsonError(409, '同意書的內容與登記時不同，已拒絕開啟');
  }
}
