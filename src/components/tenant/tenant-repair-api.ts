// 承租人端修繕 API 的呼叫（MIL-141）。畫面只透過這裡呼叫 /api/tenant/cases/[id]/repairs。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 報修用 multipart：description、location、annexRowNo、最多 3 個 photo。報修人、管道、報修日由伺服器決定，這裡不送。

import { tenantRepairErrorText, TENANT_REPAIR_TEXT } from '@/lib/labels/tenant-repair-labels';
import type { TenantAnnexRow, TenantRepairView } from '@/lib/tenant';

export type TenantRepairResult<T> = { ok: true; data: T; annexRows?: TenantAnnexRow[] } | { ok: false; status: number; code: string | null; message: string };

const base = (caseId: string) => `/api/tenant/cases/${caseId}/repairs`;

async function call<T>(url: string, init: RequestInit | undefined, failure: (status: number, code: string | null, serverMessage?: string | null) => string): Promise<TenantRepairResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0, code: null, message: TENANT_REPAIR_TEXT.genericError };
  }
  let json: { data?: T; annexRows?: TenantAnnexRow[]; error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok || json.data === undefined) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: failure(res.status, code, json.error) };
  }
  return { ok: true, data: json.data, ...(json.annexRows ? { annexRows: json.annexRows } : {}) };
}

/** 讀失敗一律寫固定的「無法讀取」。伺服器對權限與不存在回同一個 404，畫面分不出原因。 */
export const listTenantRepairs = (caseId: string) => call<TenantRepairView[]>(base(caseId), undefined, () => TENANT_REPAIR_TEXT.loadFailed);

export interface TenantReportBody {
  description: string;
  location: string;
  annexRowNo: string;
  photos: readonly File[];
}

/** 報修。沒填的部位與沒選的設備不送。 */
export function reportTenantRepair(caseId: string, body: TenantReportBody) {
  const form = new FormData();
  form.set('description', body.description.trim());
  if (body.location.trim() !== '') form.set('location', body.location.trim());
  if (body.annexRowNo !== '') form.set('annexRowNo', body.annexRowNo);
  for (const photo of body.photos) form.append('photo', photo);
  return call<TenantRepairView>(base(caseId), { method: 'POST', body: form }, tenantRepairErrorText);
}

export const tenantRepairPhotoUrl = (caseId: string, repairId: string, photoId: string): string => `${base(caseId)}/${repairId}/photos/${photoId}`;
