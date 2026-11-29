// 點交證明在系統外完成 API 的呼叫（MIL-254 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/inspections/[inspectionId]/external-completion。
// 每個函式回 { ok: true, ... } 或 { ok: false, ... }，不丟例外。網路失敗時 status 是 0。

import type { ExternalCompletionRecord } from '@/lib/inspection-external-completion/types';
import { externalCompletionErrorText } from '@/lib/labels/inspection-external-completion-labels';

export interface ExternalCompletionReadResult {
  record: ExternalCompletionRecord | null;
  /** 現在能不能記錄。 */
  canRecord: boolean;
  /** 現在不能記錄的原因碼。身分與角色通過才有值，沒有擋下是 null。 */
  blocker: string | null;
}

/** 讀記錄。404 與其他錯誤都回 { ok: false }，畫面改用點交資料裡的摘要。 */
export type GetExternalCompletionResult = { ok: true; data: ExternalCompletionReadResult } | { ok: false; status: number };

export type RecordExternalCompletionApiResult =
  | { ok: true; record: ExternalCompletionRecord }
  | { ok: false; status: number; code: string | null; message: string };

export const externalCompletionUrl = (caseId: string, inspectionId: string) => `/api/cases/${caseId}/inspections/${inspectionId}/external-completion`;
export const externalCompletionScanUrl = (caseId: string, inspectionId: string) => `${externalCompletionUrl(caseId, inspectionId)}/scan`;

export async function getExternalCompletion(caseId: string, inspectionId: string): Promise<GetExternalCompletionResult> {
  let res: Response;
  try {
    res = await fetch(externalCompletionUrl(caseId, inspectionId));
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  try {
    const json = (await res.json()) as { data?: ExternalCompletionRecord | null; meta?: { canRecord?: boolean; blocker?: string | null } };
    return { ok: true, data: { record: json.data ?? null, canRecord: json.meta?.canRecord === true, blocker: json.meta?.blocker ?? null } };
  } catch {
    return { ok: false, status: res.status };
  }
}

/** 記錄證明在系統外完成。body 是 multipart，不設 Content-Type，讓瀏覽器帶 boundary。 */
export async function recordExternalCompletion(caseId: string, inspectionId: string, body: FormData): Promise<RecordExternalCompletionApiResult> {
  let res: Response;
  try {
    res = await fetch(externalCompletionUrl(caseId, inspectionId), { method: 'POST', body });
  } catch {
    return { ok: false, status: 0, code: null, message: externalCompletionErrorText(0, null) };
  }
  let json: { data?: { state: string; record: ExternalCompletionRecord }; error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (res.ok && json.data) return { ok: true, record: json.data.record };
  const code = json.code ?? null;
  return { ok: false, status: res.status, code, message: externalCompletionErrorText(res.status, code, json.error) };
}
