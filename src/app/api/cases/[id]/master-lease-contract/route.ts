import { NextRequest } from 'next/server';
import { caseIdOf, type CaseRouteCtx } from '@/lib/case-store/route';
import { contractNotFound } from '@/lib/contracts/route';
import { requestContext } from '@/lib/current-request-context';
import { getFileStore } from '@/lib/file-store';
import { jsonError } from '@/lib/http';
import { loadMasterLeaseSignedPdfForOwner } from '@/lib/master-lease-owner-read';
import { Unauthenticated } from '@/lib/request-context';

// 屋主讀包租合約本文（MIL-211 資料段二甲）。只讀，只給已簽完的包租合約的已簽 PDF，限包租案件的屋主（lessor 成員）。
// 路徑上的 ID 是包租案件的 ID。屋主在案件詳情讀得到案件，合約列另給目前合約的狀態。
// 讀不到的一切情況（格式錯誤的 ID、不存在、別的組織、不是屋主、不是包租案件、合約沒簽完、檔案不在）
// 回應都與「合約不存在」逐位元相同（P0-02 AC1）。主辦組織自己讀合約走 GET /api/contracts/[id]，這支不改它的行為。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const caseId = await caseIdOf(params);
  if (!caseId) return contractNotFound();
  let rc;
  try {
    rc = await requestContext();
  } catch (error) {
    if (error instanceof Unauthenticated) return jsonError(401, error.message);
    throw error;
  }
  if (rc.kind !== 'org' && rc.kind !== 'party') return contractNotFound();
  const pdf = await loadMasterLeaseSignedPdfForOwner(rc, caseId, getFileStore('signed-document'));
  if (!pdf) return contractNotFound();
  return new Response(new Uint8Array(pdf.bytes), {
    headers: {
      'Content-Type': pdf.contentType,
      'Content-Disposition': contentDisposition(pdf.fileName),
      // 個人的法律文件，不讓共用快取留存
      'Cache-Control': 'private, no-store',
    },
  });
}

/** 檔名可能含中文：ASCII 備援加 RFC 5987 的 UTF-8 檔名，瀏覽器優先用後者。 */
function contentDisposition(fileName: string): string {
  const ascii = fileName.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(fileName)}`;
}
