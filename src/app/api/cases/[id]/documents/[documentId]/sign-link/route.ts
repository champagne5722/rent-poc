import type { NextRequest } from 'next/server';
import type { CaseDocumentRouteCtx } from '@/lib/case-documents/route';
import { documentSignLink } from '@/lib/case-documents/signing-actions';

/** 取得附件二或不動產說明書當前簽署人的簽署連結，業者自己轉交（#1292）。連結能代簽，視同寫入，與契約書的 /api/contracts/[id]/sign-link 同一組權限。 */
export async function GET(request: NextRequest, { params }: CaseDocumentRouteCtx) {
  return documentSignLink(request, params);
}
