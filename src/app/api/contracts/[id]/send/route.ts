import { NextRequest } from 'next/server';
import { authorizeIgnoringState, continueOnRecord } from '@/lib/authorize';
import { getContractCaseId } from '@/lib/contracts';
import { contractIdOf, contractNotFound, type ContractRouteCtx } from '@/lib/contracts/route';
import { sendContractForSigning } from '@/lib/contracts/send';
import { jsonError, jsonOk } from '@/lib/http';
import { readInOrgTx } from '@/lib/org-route';
import { dispatchConsentMails } from '@/lib/sublease-consent-delivery/dispatch';
import { signing, signingErrorResponse } from '@/lib/signing-module';
import { SIGNING_METHODS, type SigningMethod } from '@/lib/signing-module/provider';

/**
 * 送簽方式：本文是選填的 JSON `{ "method": "online" | "paper" }`。沒有本文或沒有 method 時用草稿選的簽署方式（回 null）。
 * 草稿還沒選時，有沒有帶 method 都擋下（signing_method_required，#1137）。
 * 方式不認得回 400。紙本送出與線上送簽共用同一個入口與同一組送簽前檢查，差別只有簽署模組的 method 選項（MIL-249）。
 */
async function readSendMethod(request: NextRequest): Promise<SigningMethod | null | Response> {
  const text = await request.text();
  if (text.trim() === '') return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return jsonError(400, '請求內容格式有誤');
  }
  if (typeof body !== 'object' || body === null || Array.isArray(body)) return jsonError(400, '請求內容格式有誤');
  const method = (body as Record<string, unknown>).method;
  if (method === undefined) return null;
  if (typeof method !== 'string' || !(SIGNING_METHODS as readonly string[]).includes(method)) {
    return jsonError(400, '不支援的簽署方式', 'invalid_method');
  }
  return method as SigningMethod;
}

// 送簽：驗證欄位 → 審閱期等送簽前檢查 → 產出 PDF → 交給簽署模組（建立簽署任務，合約進入「待乙方簽」）
// 帶 { "method": "paper" } 是紙本送出（MIL-249）：同一組檢查，審閱期的閘門對紙本不擋（MIL-242），簽署模組建立紙本任務，
// 之後由業者上傳掃描檔（POST /api/contracts/[id]/paper-signing）。紙本送出後要列印的 PDF 走 GET /api/contracts/[id]/pdf。
// 核心在 lib/contracts/send.ts（種子共用）。這裡只讀請求、授權、並把結果對應成回應。
// 不傳時間：每一筆寫入由資料庫在寫入當下取，不讀請求內容（#856）。

/** 權限不通過或沒登入時，readInOrgTx 給的回應。lib 的交易內丟出它，這裡在最外層接住。 */
class EarlyResponse extends Error {
  constructor(readonly response: Response) {
    super('early response');
  }
}

/** 送簽已經提交，所以這裡的任何錯誤都只寫 log，不得讓業者看到送簽失敗。沒派送的信由排程寄。 */
async function dispatchAfterSend(contractId: string): Promise<void> {
  try {
    const at = await readInOrgTx(async (tx) => ({
      caseId: await getContractCaseId(tx, contractId),
      orgId: (await tx.query<{ id: string }>(`SELECT current_setting('app.org_id', true) AS id`)).rows[0].id,
    }));
    if (at.ok && at.value.caseId !== null) await dispatchConsentMails(at.value.orgId, at.value.caseId);
  } catch (error) {
    console.error('[sublease-consent-delivery] 送簽後派送交付信失敗', error);
  }
}

export async function POST(request: NextRequest, { params }: ContractRouteCtx) {
  const id = await contractIdOf(params);
  if (!id) return contractNotFound();
  const method = await readSendMethod(request);
  if (method instanceof Response) return method;
  try {
    const result = await sendContractForSigning(
      {
        inOrg: async (fn) => {
          // 送簽分好幾個交易，只有第一個授權。屋主接手的案件每個交易都要切到資料所在的組織（#1594）
          const read = await readInOrgTx(async (tx) => {
            await continueOnRecord(tx, { kind: 'contract', id });
            return fn(tx);
          });
          if (!read.ok) throw new EarlyResponse(read.response);
          return read.value;
        },
        signing,
        authorize: (tx, contractId) => authorizeIgnoringState(tx, 'contract.draft_send', { type: 'contract', id: contractId }),
      },
      id,
      method,
    );
    switch (result.kind) {
      case 'sent':
        // 轉租：送簽時排入的附件二交付信馬上派送（#1053）。派送失敗不影響送簽的結果
        await dispatchAfterSend(id);
        // 線上送簽的回應形狀不變（既有的呼叫端與測試依賴它），紙本多帶 method: 'paper'
        return jsonOk({ data: result.data });
      case 'not_found':
        return contractNotFound();
      case 'refused':
        return jsonError(result.status, result.message, result.extra ? { extra: result.extra } : {});
      case 'reasons':
        return jsonOk({ error: result.error, reasons: result.reasons }, { status: result.status });
      case 'signing_failed':
        return signingErrorResponse(result.error, '送簽失敗');
    }
  } catch (e) {
    if (e instanceof EarlyResponse) return e.response;
    throw e;
  }
}
