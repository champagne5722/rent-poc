import type { NextRequest } from 'next/server';
import { jsonError, jsonOk } from '../http';
import { maskEmail } from '../mask-email';
import { documentSubject, signing, signingErrorResponse } from '../signing-module';
import { documentOfCase, type CaseDocumentRouteCtx } from './route';

// 案件文件（附件二、不動產說明書）簽署中的重寄通知與取得簽署連結（#1292，ADR-0112 決議 4）。
// 權限與契約書的重寄、取得連結用同一組動作（contract.resend、contract.sign_link），對象是案件。
// 簽署服務商的呼叫、頻率限制與寄信失敗的處理都在共用的簽署模組，這裡不另寫一套。
// 回應的 Email 一律遮罩：業者只需要知道寄給哪一位，不需要看到完整 Email。

type Found = { ok: true; subject: ReturnType<typeof documentSubject>; caseId: string } | { ok: false; response: Response };

async function findSigningDocument(params: CaseDocumentRouteCtx['params'], action: 'contract.resend' | 'contract.sign_link'): Promise<Found> {
  const found = await documentOfCase(params, action, { ignoreCaseState: true });
  if (!found.ok) return found;
  const { document } = found;
  if (document.status !== 'signing') return { ok: false, response: jsonError(409, '只有簽署中的文件可以這樣做', 'document_not_signing') };
  const subject = documentSubject(document.type, document.id);
  // 紙本簽署沒有電子簽署任務，沒有待簽方的連結，也沒有信可以重寄
  if (!(await signing.getProgress(subject))) return { ok: false, response: jsonError(409, '紙本簽署的文件沒有簽署連結，也不能重寄通知', 'document_paper_signing') };
  return { ok: true, subject, caseId: document.caseId };
}

/** POST：重寄簽署通知給當前待簽方。200 { data: { resent_to（遮罩）, name, role } }。 */
export async function resendDocumentNotice(params: CaseDocumentRouteCtx['params']): Promise<Response> {
  const found = await findSigningDocument(params, 'contract.resend');
  if (!found.ok) return found.response;
  try {
    const { signer } = await signing.resend(found.subject);
    return jsonOk({ data: { resent_to: maskEmail(signer.email), name: signer.name, role: signer.role } });
  } catch (e) {
    return signingErrorResponse(e, '重寄通知失敗');
  }
}

/** GET：向簽署服務商現查當前簽署人的連結，簽完導回案件頁。連結能代簽，所以不快取。 */
export async function documentSignLink(request: NextRequest, params: CaseDocumentRouteCtx['params']): Promise<Response> {
  const found = await findSigningDocument(params, 'contract.sign_link');
  if (!found.ok) return found.response;
  // standalone 在反向代理後方時，request.url 的 origin 是 0.0.0.0:<port>，所以部署環境必須設定 APP_ORIGIN
  const origin = process.env.APP_ORIGIN ?? new URL(request.url).origin;
  try {
    const { signer, url } = await signing.getSignLink(found.subject, `${origin}/cases/${found.caseId}`);
    return jsonOk({ data: { role: signer.role, name: signer.name, email: maskEmail(signer.email), sign_link: url } }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (e) {
    return signingErrorResponse(e, '取得簽署連結失敗');
  }
}
