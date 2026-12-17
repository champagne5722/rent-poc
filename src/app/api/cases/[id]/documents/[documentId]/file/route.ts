import { NextRequest } from 'next/server';
import { documentOfCase, type CaseDocumentRouteCtx } from '@/lib/case-documents/route';
import { documentSubject, signedFileResponse } from '@/lib/signing-module';

/** 已簽的附件二或不動產說明書。轉租時把附件二交給次承租人（條例第 29 條第 2 項）。 */
export async function GET(_request: NextRequest, { params }: CaseDocumentRouteCtx) {
  const found = await documentOfCase(params, 'contract.read');
  if (!found.ok) return found.response;
  return signedFileResponse(documentSubject(found.document.type, found.document.id), 'signed_pdf');
}
