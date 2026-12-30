import type { NextRequest } from 'next/server';
import { jsonError, jsonOk } from '../http';
import { listCaseDocuments } from '../case-store/documents';
import { maskEmail } from '../mask-email';
import { readInOrgTx } from '../org-route';
import { documentSubject, signing, signingErrorResponse } from '../signing-module';
import { SIGNING_STATUSES } from '../types';
import { REQUIREMENT_OF, type CaseDocument, type CaseDocumentType } from './repository';
import { documentOfCase, type CaseDocumentRouteCtx } from './route';

// 案件文件（附件二、不動產說明書）簽署中的重寄通知與取得簽署連結（#1292，ADR-0112 決議 4）。
// 權限與契約書的重寄、取得連結用同一組動作（contract.resend、contract.sign_link），對象是案件。
// 簽署服務商的呼叫、頻率限制與寄信失敗的處理都在共用的簽署模組，這裡不另寫一套。
// 回應的 Email 一律遮罩：業者只需要知道寄給哪一位，不需要看到完整 Email。

type Found = { ok: true; subject: ReturnType<typeof documentSubject>; caseId: string } | { ok: false; response: Response };

// 讀取失敗時回讀取本身的錯誤回應，不當成「沒有完成方式」落到「找不到簽署任務」（#1370）
async function completionMethodOf(caseId: string, type: CaseDocumentType): Promise<{ ok: true; method: string | null } | { ok: false; response: Response }> {
  const read = await readInOrgTx(async (tx) => (await listCaseDocuments(tx, caseId)).find((d) => d.requirementKey === REQUIREMENT_OF[type])?.completionMethod ?? null);
  return read.ok ? { ok: true, method: read.value } : { ok: false, response: read.response };
}

/** 紙本簽署的文件不能單獨撤回時的說明。 */
export const PAPER_VOID_REFUSAL = '紙本簽署的文件接在契約書後面一起簽，不能單獨撤回。要撤回時，請撤回契約書';

/**
 * 紙本簽署的文件不得單獨撤回（#1720）。紙本的附件二沒有自己的簽署任務，狀態跟著契約書走（paper.ts）：
 * 單獨撤回之後，契約書簽完時它已經不在簽署中，不會跟著完成，案件就停在簽署中。
 *
 * 只在案件有契約書正在簽署中時才擋。契約書已經不在簽署中、紙本的文件卻還在簽署中時（修正之前的資料，或資料不一致），
 * 「跟著契約書一起簽」已經不成立，沒有任何操作能讓它結束：這時放行，撤回是它唯一的出口（出口守門 case-exits-signing.guard.route.test.ts）。
 * 讀取失敗時回讀取本身的錯誤。能撤回時回 null。
 */
export async function refuseVoidOnPaper(document: Pick<CaseDocument, 'caseId' | 'type'>): Promise<Response | null> {
  const read = await readInOrgTx(async (tx) => {
    const method = (await listCaseDocuments(tx, document.caseId)).find((d) => d.requirementKey === REQUIREMENT_OF[document.type])?.completionMethod ?? null;
    if (method !== 'paper') return false;
    const { rows } = await tx.query(`SELECT 1 FROM org.contracts WHERE case_id = $1 AND status = ANY($2::text[]) LIMIT 1`, [document.caseId, [...SIGNING_STATUSES]]);
    return rows.length > 0;
  });
  if (!read.ok) return read.response;
  return read.value ? jsonError(409, PAPER_VOID_REFUSAL, 'document_paper_signing') : null;
}

async function findSigningDocument(params: CaseDocumentRouteCtx['params'], action: 'contract.resend' | 'contract.sign_link'): Promise<Found> {
  const found = await documentOfCase(params, action, { ignoreCaseState: true });
  if (!found.ok) return found;
  const { document } = found;
  if (document.status !== 'signing') return { ok: false, response: jsonError(409, '只有簽署中的文件可以這樣做', 'document_not_signing') };
  const subject = documentSubject(document.type, document.id);
  // 紙本簽署沒有電子簽署任務。看文件項目記的完成方式（org.case_documents.completion_method），不從「沒有任務」推斷
  const read = await completionMethodOf(document.caseId, document.type);
  if (!read.ok) return read;
  if (read.method === 'paper') return { ok: false, response: jsonError(409, '紙本簽署的文件沒有簽署連結，也不能重寄通知', 'document_paper_signing') };
  // 線上簽署中卻找不到簽署任務：資料不一致，不誤報成紙本
  if (!(await signing.getProgress(subject))) return { ok: false, response: jsonError(409, '找不到這份文件的簽署任務，請聯絡平台', 'document_signing_task_missing') };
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
