// 畫面呼叫自家 API 的共用結果（#763）。失敗時帶 API 回的訊息，由畫面原文顯示。
// 被擋下的原因（例如只開放屋主、物件未核對）在 API 的 `error` 欄位，不在畫面另寫一份。

export type ApiCallResult<T> = { ok: true; data: T } | { ok: false; message: string; code?: string };

export async function callApi<T = unknown>(
  url: string,
  init: { method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'; body?: unknown },
  fallbackMessage: string,
  fetcher: typeof fetch = fetch,
): Promise<ApiCallResult<T>> {
  try {
    const res = await fetcher(url, {
      method: init.method,
      ...(init.body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(init.body) }),
    });
    const json: { data?: T; error?: string; code?: string } = await res.json().catch(() => ({}));
    if (!res.ok) return { ok: false, message: json.error ?? fallbackMessage, ...(json.code ? { code: json.code } : {}) };
    return { ok: true, data: json.data as T };
  } catch {
    return { ok: false, message: fallbackMessage };
  }
}
