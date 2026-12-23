import { NextRequest } from 'next/server';
import { expect } from 'vitest';
import { GET as sendCheck } from './[id]/send-check/route';
import { POST as send } from './[id]/send/route';

// route 測試用（#1116）：同一份合約先問送簽前檢查 API，再送簽，斷言兩者一致：
// 檢查說可以送簽時送簽成功；檢查列出原因時送簽被擋，而且送簽回的原因碼都在檢查的清單裡。
// 這個檔只給測試用，不在正式程式碼裡引用。

type Body = Record<string, unknown>;
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });

export interface SendCheckBody {
  sendable: boolean;
  /** 草稿選的簽署方式，還沒選是 null（#1137）。 */
  method: 'online' | 'paper' | null;
  reasons: { code: string; message: string; field?: string }[];
  notices: unknown[];
}

/** 呼叫送簽前檢查 API。method 沒帶時用草稿記下的簽署方式。 */
export async function checkSend(id: string, method?: 'online' | 'paper'): Promise<SendCheckBody> {
  const res = await sendCheck(new NextRequest(`http://localhost/api/contracts/${id}/send-check${method ? `?method=${method}` : ''}`), ctx(id));
  expect(res.status, await res.clone().text()).toBe(200);
  return ((await res.json()) as { data: SendCheckBody }).data;
}

/** 送簽回應裡的原因碼：送簽前檢查的原因清單，或單一的 code。 */
export function sendCodesOf(body: Body): string[] {
  const reasons = Array.isArray(body.reasons) ? (body.reasons as { code: string }[]).map((r) => r.code) : [];
  return reasons.length > 0 ? reasons : typeof body.code === 'string' ? [body.code] : [];
}

/** 先檢查再送簽，斷言一致，回傳送簽的回應（本文還沒讀）與檢查結果。 */
export async function checkThenSend(id: string, method?: 'online' | 'paper'): Promise<{ res: Response; check: SendCheckBody }> {
  const check = await checkSend(id, method);
  const res = await send(new NextRequest('http://localhost/api/contracts/x/send', { method: 'POST', ...(method ? { body: JSON.stringify({ method }) } : {}) }), ctx(id));
  const body = (await res.clone().json().catch(() => ({}))) as Body;
  if (check.sendable) {
    expect(res.status, `檢查說可以送簽，送簽卻失敗：${JSON.stringify(body)}`).toBe(200);
  } else {
    expect(res.status, `檢查列出原因 ${JSON.stringify(check.reasons)}，送簽卻成功`).toBeGreaterThanOrEqual(400);
    const listed = check.reasons.map((r) => r.code);
    const sent = sendCodesOf(body);
    // 分流條件或簽署人資料有誤時，送簽回 reasons: [] 與錯誤訊息，檢查用 routing_invalid 或 signers_invalid 列出
    if (sent.length === 0) expect(listed.some((c) => c === 'routing_invalid' || c === 'signers_invalid'), JSON.stringify({ body, listed })).toBe(true);
    for (const code of sent) expect(listed, `送簽擋下的原因 ${code} 不在檢查的清單`).toContain(code);
  }
  return { res, check };
}
