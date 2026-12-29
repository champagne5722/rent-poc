// 取消應收期別的 API 呼叫（#1043）。畫面只透過這裡呼叫 /api/cases/[id]/ledger/cancel-periods。終止日由結算的讀取結果提供（#1196）。
// 回 { ok: true, ... } 或 { ok: false, ... }，不丟例外。網路失敗時 status 是 0。

import { cancelPeriodsErrorText, CANCEL_PERIODS_TEXT, type CancelPeriodsStatus } from './cancel-periods';

/** releasedToPrepaid：被取消期別上已收的租金轉成預收租金的金額（#1784）。 */
export type CancelPeriodsResult = { ok: true; cancelledPeriods: string[]; releasedToPrepaid: number } | { ok: false; status: number; code: string | null; message: string };

export const cancelPeriodsUrl = (caseId: string) => `/api/cases/${caseId}/ledger/cancel-periods`;

/** forOwner 是確認視窗寫的授權方式：這次是不是代屋主取消。送出時已經變了的話，伺服器不取消，請人重新確認（409 cancel_authority_changed）。 */
export async function cancelPeriods(caseId: string, terminationDate: string, forOwner: boolean): Promise<CancelPeriodsResult> {
  let res: Response;
  try {
    res = await fetch(cancelPeriodsUrl(caseId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ terminationDate, forOwner }) });
  } catch {
    return { ok: false, status: 0, code: null, message: CANCEL_PERIODS_TEXT.genericError };
  }
  let json: { data?: { cancelledPeriods?: string[]; releasedToPrepaid?: number }; error?: string; code?: string; termStart?: string | null; termEnd?: string | null } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: cancelPeriodsErrorText(code, json.error, json) };
  }
  return { ok: true, cancelledPeriods: json.data?.cancelledPeriods ?? [], releasedToPrepaid: typeof json.data?.releasedToPrepaid === 'number' ? json.data.releasedToPrepaid : 0 };
}

/**
 * 讀這件案件的應收期別現在能不能取消（#1784，GET 同一個網址）。讀不到（404、網路失敗、回應不是 JSON）回 null：畫面什麼都不顯示。
 */
export async function getCancelPeriodsStatus(caseId: string): Promise<CancelPeriodsStatus | null> {
  try {
    const res = await fetch(cancelPeriodsUrl(caseId), { method: 'GET' });
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: CancelPeriodsStatus };
    return json.data ?? null;
  } catch {
    return null;
  }
}
