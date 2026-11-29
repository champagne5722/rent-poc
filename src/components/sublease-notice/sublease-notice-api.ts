// 通知屋主的 API 呼叫（MIL-211 畫面段甲）。畫面只透過這裡呼叫 /api/cases/[id]/sublease-owner-notice。
// 每個函式回 { ok: true, ... } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 通知內文含次承租人的姓名與通訊地址：不寫進網址與 console。

import { ownerNoticeRecordErrorText, ownerNoticeResendErrorText } from '@/lib/labels/lease-family-labels';
import type { SubleaseOwnerNoticeStatus } from '@/lib/sublease-owner-notice/reads';

export type NoticeStatusResult = { ok: true; data: SubleaseOwnerNoticeStatus } | { ok: false; status: number };
export type RecordResult = { ok: true } | { ok: false; status: number; code: string | null; message: string };
export type ResendResult = { ok: true } | { ok: false; status: number; code: string | null; message: string };

export const ownerNoticeUrl = (caseId: string) => `/api/cases/${caseId}/sublease-owner-notice`;
export const ownerNoticeRecordUrl = (caseId: string) => `${ownerNoticeUrl(caseId)}/record`;
export const ownerNoticeEvidenceUrl = (caseId: string) => `${ownerNoticeUrl(caseId)}/evidence`;

/** 讀通知狀態。不是主辦組織或沒有權限時伺服器回 404，呼叫端據此不畫這一區。 */
export async function getOwnerNoticeStatus(caseId: string): Promise<NoticeStatusResult> {
  let res: Response;
  try {
    res = await fetch(ownerNoticeUrl(caseId));
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  try {
    const json = (await res.json()) as { data?: SubleaseOwnerNoticeStatus };
    return json.data ? { ok: true, data: json.data } : { ok: false, status: 500 };
  } catch {
    return { ok: false, status: 500 };
  }
}

/** 補寄。沒有請求本文：收件人由伺服器取案件的屋主。錯誤文字是固定的，不顯示伺服器的原始訊息。 */
export async function postOwnerNoticeResend(caseId: string): Promise<ResendResult> {
  let res: Response;
  try {
    res = await fetch(ownerNoticeUrl(caseId), { method: 'POST' });
  } catch {
    return { ok: false, status: 0, code: null, message: ownerNoticeResendErrorText(0, null) };
  }
  if (res.ok) return { ok: true };
  let code: string | null = null;
  try {
    code = ((await res.json()) as { code?: string }).code ?? null;
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  return { ok: false, status: res.status, code, message: ownerNoticeResendErrorText(res.status, code) };
}

/** 記錄系統外的書面通知（MIL-259）。body 是 multipart，不設 Content-Type，讓瀏覽器帶 boundary。錯誤文字是固定的。 */
export async function postOwnerNoticeRecord(caseId: string, body: FormData): Promise<RecordResult> {
  let res: Response;
  try {
    res = await fetch(ownerNoticeRecordUrl(caseId), { method: 'POST', body });
  } catch {
    return { ok: false, status: 0, code: null, message: ownerNoticeRecordErrorText(0, null) };
  }
  if (res.ok) return { ok: true };
  let code: string | null = null;
  try {
    code = ((await res.json()) as { code?: string }).code ?? null;
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  return { ok: false, status: res.status, code, message: ownerNoticeRecordErrorText(res.status, code) };
}
