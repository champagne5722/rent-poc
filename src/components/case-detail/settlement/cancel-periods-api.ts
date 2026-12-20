// 取消應收期別的 API 呼叫（#1043）。畫面只透過這裡呼叫 /api/cases/[id]/ledger/cancel-periods 與讀終止日。
// 回 { ok: true, ... } 或 { ok: false, ... }，不丟例外。網路失敗時 status 是 0。

import { cancelPeriodsErrorText, CANCEL_PERIODS_TEXT, terminationDateOf, type CaseEventLike } from './cancel-periods';

export type CancelPeriodsResult = { ok: true; cancelledPeriods: string[] } | { ok: false; status: number; code: string | null; message: string };

export const cancelPeriodsUrl = (caseId: string) => `/api/cases/${caseId}/ledger/cancel-periods`;

export async function cancelPeriods(caseId: string, terminationDate: string): Promise<CancelPeriodsResult> {
  let res: Response;
  try {
    res = await fetch(cancelPeriodsUrl(caseId), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ terminationDate }) });
  } catch {
    return { ok: false, status: 0, code: null, message: CANCEL_PERIODS_TEXT.genericError };
  }
  let json: { data?: { cancelledPeriods?: string[] }; error?: string; code?: string; termStart?: string | null; termEnd?: string | null } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: cancelPeriodsErrorText(code, json.error, json) };
  }
  return { ok: true, cancelledPeriods: json.data?.cancelledPeriods ?? [] };
}

/** 讀終止日。讀不到、或不是提前終止時回 null。 */
export async function getTerminationDate(caseId: string): Promise<string | null> {
  try {
    const res = await fetch(`/api/cases/${caseId}`);
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: { events?: CaseEventLike[] } };
    return terminationDateOf(json.data?.events ?? []);
  } catch {
    return null;
  }
}
