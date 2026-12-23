import type { NextRequest } from 'next/server';
import type { CaseDocumentRouteCtx } from '@/lib/case-documents/route';
import { resendDocumentNotice } from '@/lib/case-documents/signing-actions';

/** 重寄簽署通知給附件二或不動產說明書的當前待簽方（#1292）。與契約書的 /api/contracts/[id]/resend 同一套簽署模組，回應的 Email 遮罩。 */
export async function POST(_request: NextRequest, { params }: CaseDocumentRouteCtx) {
  return resendDocumentNotice(params);
}
