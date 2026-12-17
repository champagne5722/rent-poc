import { NextRequest } from 'next/server';
import { documentOfCase, type CaseDocumentRouteCtx } from '@/lib/case-documents/route';
import { jsonOk } from '@/lib/http';
import { documentSubject, signing, signingErrorResponse } from '@/lib/signing-module';

/** 撤回簽署中的附件二或不動產說明書。撤回之後案件照 ADR-0112 決議 4 推導：沒有任何一份在簽或已完成時回草稿。 */
export async function POST(_request: NextRequest, { params }: CaseDocumentRouteCtx) {
  const found = await documentOfCase(params, 'contract.void');
  if (!found.ok) return found.response;
  try {
    await signing.voidTask(documentSubject(found.document.type, found.document.id));
    return jsonOk({ data: { id: found.document.id } });
  } catch (e) {
    return signingErrorResponse(e, '撤回失敗');
  }
}
