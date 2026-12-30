import { NextRequest } from 'next/server';
import { appendAudit } from '@/lib/audit';
import { keepFileReadAudit } from '@/lib/audit/file-read';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';
import { getNoticeEvidenceRef, openNoticeEvidence, type NoticeEvidenceRef } from '@/lib/sublease-owner-notice/external-record';

// 下載記錄系統外的書面通知時附的憑證（MIL-259）。權限是 sublease_owner_notice.read：只有轉租案件的主辦組織成員，含 viewer。
// 屋主、承租人與別的組織的回應與案件不存在相同：屋主讀不到備註與憑證。
// 每次下載在讀檔之前，於同一個交易寫稽核事件 sublease_owner_notice.evidence_read（事件提交後才讀檔）。payload 只放案件 ID 與通知 ID。
// 讀檔後核對 SHA-256，內容與紀錄不同時拒絕。檔案只可能是 PDF（寫入時以檔頭驗證過），加 nosniff 與 no-store，不讓共用快取留存。
// 回應：200 檔案本體。沒有憑證回 404 `no_evidence`。檔案遺失回 404 `file_missing`，內容不符回 409 `file_corrupted`。
export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  // 檔案讀取在交易外（交易內不得有檔案 I/O，ADR-0012 決議 10），所以先在交易內過權限、寫稽核並取得位置
  const found = await readInOrgTx(async (tx): Promise<NoticeEvidenceRef | null> => {
    await authorize(tx, 'sublease_owner_notice.read', { type: 'case', id }, { forWrite: true });
    const ref = await getNoticeEvidenceRef(tx, id);
    if (ref) {
      await appendAudit(tx, {
        action: 'sublease_owner_notice.evidence_read',
        object: { type: 'case', id },
        payload: { case_id: id, notice_id: ref.noticeId },
      });
      keepFileReadAudit();
    }
    return ref;
  });
  if (!found.ok) return found.response;
  const ref = found.value;
  if (!ref) return jsonError(404, '這個案件沒有書面通知的憑證', 'no_evidence');

  const opened = await openNoticeEvidence(ref);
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
      return jsonError(404, '憑證已遺失', 'file_missing');
    case 'file_corrupted':
      return jsonError(409, '憑證的內容與記錄時不同，已拒絕下載', 'file_corrupted');
  }
}
