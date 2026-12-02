import { saveErrorMessage } from './editor-form';
import { registerOutcome } from './registration-display';

// 登錄物件的送出（#273）：POST /api/properties，回傳結果的種類。不依賴 React，fetch 由呼叫端傳入，所以能用假的 fetch 測。
// 頁面只依結果顯示訊息與換頁。登錄是送出登錄申請，不是建立物件（ADR-0031）。

export type RegisterSubmitResult =
  /** 新的登錄申請：導到那一份申請的詳情頁。 */
  | { kind: 'submitted'; message: string; href: string }
  /** 自己的組織已登錄過同一個建號：導到既有的那一筆。 */
  | { kind: 'existing'; message: string; href: string }
  /** 回應成功但沒有 id：留在原頁，欄位保留。 */
  | { kind: 'no_id'; message: string }
  /** 伺服器回錯誤：訊息是後端的原文，沒有訊息時是通用文字。 */
  | { kind: 'server_error'; message: string }
  /** fetch 拋錯：留在原頁，欄位保留。 */
  | { kind: 'network_error'; message: string };

export async function submitRegistration(payload: Record<string, unknown>, doFetch: typeof fetch): Promise<RegisterSubmitResult> {
  try {
    const res = await doFetch('/api/properties', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) return { kind: 'server_error', message: saveErrorMessage(await res.json().catch(() => null)) };
    const json = (await res.json().catch(() => ({}))) as { data?: { id?: string; existing?: boolean } };
    const registered = registerOutcome(json.data);
    if (registered) return registered;
    return { kind: 'no_id', message: saveErrorMessage(null) };
  } catch {
    return { kind: 'network_error', message: saveErrorMessage(null) };
  }
}
