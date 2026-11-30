// 公開確認頁呼叫公開 API 的共用部分（紙本簽署 MIL-250、代辦申請 MIL-258）。
// 請求只送給同網域，不送 Referer：碼在網址裡，不讓它跟著請求離開這個網域。
// credentials 用 same-origin：demo 環境的 Basic Auth 要靠瀏覽器帶 HTTP 驗證的憑證，設 omit 會讓請求被 401 擋下。API 本來就不看登入狀態。
// 頁面不讀也不寫 cookie 與任何瀏覽器儲存。

export const PUBLIC_REQUEST = { cache: 'no-store', credentials: 'same-origin', referrerPolicy: 'no-referrer' } as const;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);

export const isText = (value: unknown): value is string => typeof value === 'string';

export async function readJson(res: Response): Promise<Record<string, unknown>> {
  try {
    const body: unknown = await res.json();
    return isRecord(body) ? body : {};
  } catch {
    return {};
  }
}

/** API 回的錯誤訊息。沒有時用固定的後備文字。 */
export const errorText = (body: Record<string, unknown>, fallback: string): string =>
  isText(body.error) && body.error !== '' ? body.error : fallback;
