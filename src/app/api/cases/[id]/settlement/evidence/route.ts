import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { caseIdOf, caseNotFound, type CaseRouteCtx } from '@/lib/case-store/route';
import { getSettlementEvidenceRef, openSettlementEvidence, type SettlementEvidenceRef } from '@/lib/case-settlement';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 下載系統外結算紀錄的證明檔（MIL-243）。權限是 case.read_settlement：只有主辦組織的成員。
// 屋主、承租人與別的組織的回應與案件不存在相同。不寫讀取稽核。
// 讀檔後核對 SHA-256，內容與紀錄不同時拒絕。檔案只可能是 PDF、JPEG、PNG（寫入時以內容驗證過），
// 加 nosniff 與 no-store，不讓共用快取留存。
// 回應：200 檔案本體。沒有證明檔回 404 `no_evidence`。檔案遺失回 404 `file_missing`，內容不符回 409 `file_corrupted`。

export async function GET(_request: NextRequest, { params }: CaseRouteCtx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();

  // 檔案讀取在交易外（交易內不得有檔案 I/O，ADR-0012 決議 10），所以先在交易內過權限並取得位置
  const found = await readInOrgTx(async (tx): Promise<{ allowed: false } | { allowed: true; ref: SettlementEvidenceRef | null }> => {
    const grant = await authorize(tx, 'case.read_settlement', { type: 'case', id });
    if (grant.via !== 'host_org') return { allowed: false };
    return { allowed: true, ref: await getSettlementEvidenceRef(tx, id) };
  });
  if (!found.ok) return found.response;
  if (!found.value.allowed) return caseNotFound();
  const ref = found.value.ref;
  if (!ref) return jsonError(404, '這個案件沒有結算證明檔', 'no_evidence');

  const opened = await openSettlementEvidence(ref);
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
      return jsonError(404, '結算證明檔已遺失', 'file_missing');
    case 'file_corrupted':
      return jsonError(409, '結算證明檔的內容與記錄時不同，已拒絕下載', 'file_corrupted');
  }
}
