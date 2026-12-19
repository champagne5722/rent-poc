import { NextRequest } from 'next/server';
import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import { isUlid } from '@/lib/pg/ulid';
import { loadEnclosedCopy } from '@/lib/tenant';
import { caseIdOf, caseNotFound, contentDisposition, inTenantContext } from '@/lib/tenant/route';

// 下載附給承租人的已簽文件（#929）：轉租案件的次承租人下載出租人簽的轉租同意確認書（條例第 29 條第 2 項）。
// 不是成員、不是承租人關係、案件不存在：與「案件不存在」相同的 404。這件案件沒有附這份文件：「文件不存在」。
// 文件編號的檢查不看案件，所以「文件不存在」不透露別人的案件。

type EnclosedCopyRouteCtx = { params: Promise<{ id: string; documentId: string }> };

export async function GET(_request: NextRequest, { params }: EnclosedCopyRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return caseNotFound();
  const { documentId } = await params;
  if (!isUlid(documentId)) return documentNotFound();
  return inTenantContext(async (rc) => {
    const result = await loadEnclosedCopy(rc, caseId, documentId, getFileStore('signed-document'));
    if (!result.ok) {
      return result.reason === 'not_found' ? documentNotFound() : jsonError(404, '這份文件沒有可下載的電子檔，請向包租業者索取');
    }
    return new Response(new Uint8Array(result.bytes), {
      headers: {
        'Content-Type': result.contentType,
        'Content-Disposition': contentDisposition(result.fileName),
        // 個人的法律文件，不讓共用快取留存
        'Cache-Control': 'private, no-store',
      },
    });
  });
}

const documentNotFound = () => jsonError(404, '文件不存在');
