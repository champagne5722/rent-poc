// 放棄案件的 API 呼叫（MIL-253）。畫面只透過這裡呼叫 route。
// 回 { ok: true } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。

import { abandonErrorText } from '@/lib/labels/case-abandon-labels';

export type AbandonApiResult = { ok: true } | { ok: false; status: number; code: string | null; message: string };

export const abandonUrl = (caseId: string) => `/api/cases/${caseId}/abandon`;

/** 契約已簽完時要附的確認（#855）。其他情況不需要本文。 */
export interface AbandonAgreement {
  reason: string;
  contractEndedByAgreement: boolean;
}

/** 放棄案件。 */
export async function postAbandon(caseId: string, agreement?: AbandonAgreement): Promise<AbandonApiResult> {
  let res: Response;
  try {
    res = await fetch(abandonUrl(caseId), {
      method: 'POST',
      ...(agreement
        ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ reason: agreement.reason, contract_ended_by_agreement: agreement.contractEndedByAgreement }) }
        : {}),
    });
  } catch {
    return { ok: false, status: 0, code: null, message: abandonErrorText(0, null) };
  }
  let json: { error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (res.ok) return { ok: true };
  const code = json.code ?? null;
  return { ok: false, status: res.status, code, message: abandonErrorText(res.status, code, json.error) };
}
