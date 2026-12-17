import { NextRequest } from 'next/server';
import { documentOfCase, type CaseDocumentRouteCtx } from '@/lib/case-documents/route';
import { jsonOk } from '@/lib/http';
import { readJson } from '@/lib/org-route';
import { documentSubject, signing, signingErrorResponse } from '@/lib/signing-module';

/** 僅 mock 模式可用：模擬附件二或說明書的簽署事件（和合約的 /api/mock/advance 同一套）。live 模式由簽署模組回 403。 */
export async function POST(request: NextRequest, { params }: CaseDocumentRouteCtx) {
  const body = ((await readJson(request)) ?? {}) as { event?: unknown; reason?: unknown };
  const found = await documentOfCase(params, 'contract.simulate_signing');
  if (!found.ok) return found.response;
  try {
    const subject = documentSubject(found.document.type, found.document.id);
    let { status } = await signing.simulateEvent(subject, body.event, body.reason);
    // 服務商在最後一位簽完之後另送完成事件。模擬時一起送，按鈕才不用分成兩種
    if (body.event === 'signed' && (await signing.getProgress(subject))?.signers.every((s) => s.status === 'signed')) ({ status } = await signing.simulateEvent(subject, 'completed'));
    return jsonOk({ data: { id: found.document.id, status } });
  } catch (e) {
    return signingErrorResponse(e, '模擬簽署事件失敗');
  }
}
