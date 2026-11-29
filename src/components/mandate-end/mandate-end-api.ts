// 終止委託與結束此案件的 API 呼叫（MIL-245、MIL-246 畫面段）。畫面只透過這裡呼叫兩個 route。
// 每個函式回 { ok: true } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 終止原因只放在 POST 的本文，不寫進網址與 console。

import { releaseErrorText, terminateErrorText } from '@/lib/labels/mandate-end-labels';

export type EndApiResult = { ok: true } | { ok: false; status: number; code: string | null; message: string };

export const terminateUrl = (caseId: string) => `/api/cases/${caseId}/terminate`;
export const releaseUrl = (caseId: string) => `/api/cases/${caseId}/release`;

async function post(target: string, body: unknown, errorText: (status: number, code: string | null, serverMessage?: string) => string): Promise<EndApiResult> {
  let res: Response;
  try {
    res = await fetch(target, {
      method: 'POST',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, code: null, message: errorText(0, null) };
  }
  let json: { error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (res.ok) return { ok: true };
  const code = json.code ?? null;
  return { ok: false, status: res.status, code, message: errorText(res.status, code, json.error) };
}

/** 終止委託管理。本文只有 `reason`。 */
export const postTerminate = (caseId: string, reason: string): Promise<EndApiResult> => post(terminateUrl(caseId), { reason }, terminateErrorText);

/** 結束此案件。不需要本文。 */
export const postRelease = (caseId: string): Promise<EndApiResult> => post(releaseUrl(caseId), undefined, (status, code) => releaseErrorText(status, code));
