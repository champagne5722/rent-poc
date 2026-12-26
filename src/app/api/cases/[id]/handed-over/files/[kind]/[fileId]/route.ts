import { NextRequest } from 'next/server';
import { authorize } from '@/lib/authorize';
import { findHandedOverFile, openHandedOverFile } from '@/lib/case-custody-record';
import { caseIdOf, caseNotFound } from '@/lib/case-store/route';
import { jsonError } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';

// 下載前一手的紀錄裡的一個檔案（#1593）。種類與編號取自 GET /api/cases/[id]/handed-over 的 files。
// 不在紀錄裡（換手之後才上傳、別的案件的、不存在）與案件不存在是同一個 404。
// 檔案本體不在或內容和紀錄的 SHA-256 不同時不提供下載。檔案在交易外讀（交易內不得有檔案 I/O，ADR-0012 決議 10）。

type Ctx = { params: Promise<{ id: string; kind: string; fileId: string }> };

export async function GET(_request: NextRequest, { params }: Ctx) {
  const id = await caseIdOf(params);
  if (!id) return caseNotFound();
  const { kind, fileId } = await params;
  const found = await readInOrgTx(async (tx) => {
    await authorize(tx, 'case.read_handed_over', { type: 'org' });
    return findHandedOverFile(tx, id, kind, fileId);
  });
  if (!found.ok) return found.response;
  if (!found.value) return caseNotFound();
  // 儲存服務的錯誤訊息可能帶著檔名或物件的資料，裡面會有聯絡資料，所以只記種類、編號與錯誤的類別（#1594）
  const bytes = await openHandedOverFile(found.value).catch((e: unknown) => {
    console.error(`前一手的紀錄讀取檔案失敗（${kind} ${fileId}）：${e instanceof Error ? e.name : typeof e}`);
    return null;
  });
  if (!bytes) return jsonError(404, '檔案暫時無法讀取', 'file_unavailable');
  return new Response(new Uint8Array(bytes), {
    headers: {
      'content-type': found.value.contentType,
      'content-disposition': `inline; filename*=UTF-8''${encodeURIComponent(found.value.fileName)}`,
      'x-content-type-options': 'nosniff',
      'cache-control': 'private, no-store',
    },
  });
}
