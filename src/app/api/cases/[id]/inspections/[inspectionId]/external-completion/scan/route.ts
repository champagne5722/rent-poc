import { NextRequest } from 'next/server';
import { appendAudit } from '@/lib/audit';
import { keepFileReadAudit } from '@/lib/audit/file-read';
import { authorize } from '@/lib/authorize';
import { caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { idsOf, type InspectionRouteCtx } from '@/lib/inspection-records/route-support';
import {
  getExternalCompletionScanRef,
  openExternalCompletionScan,
  type ExternalCompletionScanRef,
} from '@/lib/inspection-external-completion';
import { orgContextOrNotFound } from '@/lib/inspection-external-completion/route-support';
import { readInOrgTx } from '@/lib/org-route';

// 下載點交證明在系統外完成的掃描檔（MIL-254）。權限是 inspection_certificate.read_external：只有主辦組織的成員，含 viewer。
// 屋主、承租人與別的組織的回應與案件不存在相同。
// 每次下載在讀檔之前，於同一個交易寫稽核事件 inspection_certificate.external_scan_read（事件提交後才讀檔）。payload 只放案件 ID 與點交紀錄 ID。
// 讀檔後核對 SHA-256，內容與紀錄不同時拒絕。檔案只可能是 PDF（寫入時以檔頭驗證過），加 nosniff 與 no-store，不讓共用快取留存。
// 回應：200 檔案本體。沒有掃描檔回 404 `no_scan`。檔案遺失回 404 `file_missing`，內容不符回 409 `file_corrupted`。

export async function GET(_request: NextRequest, { params }: InspectionRouteCtx) {
  const ids = await idsOf(params);
  if (!ids) return caseNotFound();
  // 沒有組織身分的人（承租人、屋主的個人身分、營運者）回應與案件不存在相同
  const org = await orgContextOrNotFound();
  if ('response' in org) return org.response;

  // 檔案讀取在交易外（交易內不得有檔案 I/O，ADR-0012 決議 10），所以先在交易內過權限、寫稽核並取得位置
  const found = await readInOrgTx(async (tx): Promise<{ allowed: false } | { allowed: true; ref: ExternalCompletionScanRef | null }> => {
    const grant = await authorize(tx, 'inspection_certificate.read_external', { type: 'case', id: ids.caseId }, { forWrite: true });
    if (grant.via !== 'host_org') return { allowed: false };
    const ref = await getExternalCompletionScanRef(tx, ids.caseId, ids.inspectionId);
    if (ref) {
      await appendAudit(tx, {
        action: 'inspection_certificate.external_scan_read',
        object: { type: 'inspection', id: ids.inspectionId },
        payload: { case_id: ids.caseId, inspection_id: ids.inspectionId },
      });
      keepFileReadAudit();
    }
    return { allowed: true, ref };
  });
  if (!found.ok) return found.response;
  if (!found.value.allowed) return caseNotFound();
  const ref = found.value.ref;
  if (!ref) return jsonError(404, '這筆點交證明沒有掃描檔', 'no_scan');

  const opened = await openExternalCompletionScan(ref);
  switch (opened.status) {
    case 'ok':
      return new Response(new Uint8Array(opened.bytes), {
        headers: {
          'content-type': ref.contentType,
          'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(ref.fileName)}`,
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
        },
      });
    case 'file_missing':
      return jsonError(404, '掃描檔已遺失', 'file_missing');
    case 'file_corrupted':
      return jsonError(409, '掃描檔的內容與記錄時不同，已拒絕下載', 'file_corrupted');
  }
}
