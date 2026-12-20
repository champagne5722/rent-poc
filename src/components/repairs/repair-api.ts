// 修繕紀錄 API 的呼叫（MIL-133 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/repairs。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。

import { repairErrorText } from '@/lib/labels/repair-labels';
import type { DetailsPatch, ForwardInput, ReportInput } from '@/lib/repairs/content';
import type { RepairAnnexRow, RepairInternalNote, RepairListMeta, RepairPhoto, RepairView } from '@/lib/repairs/types';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

export interface RepairListData {
  views: RepairView[];
  annexRows: RepairAnnexRow[];
  meta: RepairListMeta;
}

async function call<B>(url: string, init?: RequestInit): Promise<ApiResult<B>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0, code: null, message: repairErrorText(null) };
  }
  let json: Record<string, unknown> & { error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: repairErrorText(code, json.error, res.status) };
  }
  return { ok: true, data: json as B };
}

const pickData = <T>(result: ApiResult<{ data: T }>): ApiResult<T> => (result.ok ? { ok: true, data: result.data.data } : result);

const base = (caseId: string) => `/api/cases/${caseId}/repairs`;
const JSON_HEADERS = { 'Content-Type': 'application/json' };
const jsonInit = (method: string, body: unknown): RequestInit => ({ method, headers: JSON_HEADERS, body: JSON.stringify(body) });

export async function listRepairs(caseId: string): Promise<ApiResult<RepairListData>> {
  const result = await call<{ data: RepairView[]; annexRows?: RepairAnnexRow[]; meta?: RepairListMeta }>(base(caseId));
  if (!result.ok) return result;
  const { data, annexRows, meta } = result.data;
  // 伺服器沒帶 meta 時，一律當成唯讀。寫入的控制項只靠 meta 決定
  return { ok: true, data: { views: data, annexRows: annexRows ?? [], meta: meta ?? { canManage: false, canForward: false, canOwnerHandle: false } } };
}

/** 登錄一筆修繕。沒填的欄位不送。 */
export type ReportBody = Partial<Pick<ReportInput, 'description' | 'location' | 'annexRowNo' | 'channel' | 'reportedOn' | 'reporterPartyId'>>;

export const createRepair = async (caseId: string, body: ReportBody) => pickData(await call<{ data: RepairView }>(base(caseId), jsonInit('POST', body)));

export const saveDetails = async (caseId: string, repairId: string, patch: DetailsPatch) =>
  pickData(await call<{ data: RepairView }>(`${base(caseId)}/${repairId}`, jsonInit('PATCH', patch)));

export type TransitionBody =
  | { type: 'start' }
  | {
      type: 'complete';
      cost: number;
      payer: string;
      completedOn?: string;
      repairedBy?: string;
      advancedBy?: string;
      settlementMethod?: string;
      settlementOn?: string;
    }
  | { type: 'cancel'; reason?: string };

export const transitionRepair = async (caseId: string, repairId: string, body: TransitionBody) =>
  pickData(await call<{ data: RepairView }>(`${base(caseId)}/${repairId}/transition`, jsonInit('POST', body)));

/** 屋主處理修繕（票 1080）：業者不能代為處理時，屋主推進同一筆紀錄。body 與業者端相同。 */
export const transitionRepairByOwner = async (caseId: string, repairId: string, body: TransitionBody) =>
  pickData(await call<{ data: RepairView }>(`/api/owner/cases/${caseId}/repairs/${repairId}/transition`, jsonInit('POST', body)));

export async function uploadRepairPhoto(caseId: string, repairId: string, file: File, caption: string) {
  const form = new FormData();
  form.set('photo', file);
  if (caption.trim() !== '') form.set('caption', caption.trim());
  return pickData(await call<{ data: RepairPhoto }>(`${base(caseId)}/${repairId}/photos`, { method: 'POST', body: form }));
}

export const addRepairNote = async (caseId: string, repairId: string, body: string) =>
  pickData(await call<{ data: RepairInternalNote }>(`${base(caseId)}/${repairId}/notes`, jsonInit('POST', { body })));

export type ForwardBody = Partial<Omit<ForwardInput, 'description'>> & { description: string };

export const forwardRepair = async (caseId: string, body: ForwardBody) =>
  pickData(await call<{ data: RepairView }>(`/api/cases/${caseId}/repair-forwards`, jsonInit('POST', body)));

export const repairPhotoUrl = (caseId: string, repairId: string, photoId: string): string => `${base(caseId)}/${repairId}/photos/${photoId}`;

/** 轉租的修繕紀錄匯出（#1036）。GET 下載 PDF（repair.read），POST 寄給有效的承租人（repair.manage），收件人由伺服器決定。 */
export const repairExportDownloadUrl = (caseId: string): string => `${base(caseId)}/export`;

export interface RepairExportSent {
  recordCount: number;
  sent: number;
  failed: number;
  fileName: string;
  sha256: string;
  auditWarning?: boolean;
}

export const sendRepairExport = async (caseId: string) => pickData(await call<{ data: RepairExportSent }>(`${base(caseId)}/export`, { method: 'POST' }));

export const DEFAULT_EXPORT_FILE_NAME = '修繕紀錄.pdf';

function fileNameOf(disposition: string | null): string {
  const match = disposition?.match(/filename\*=UTF-8''([^;]+)/i);
  if (!match) return DEFAULT_EXPORT_FILE_NAME;
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return DEFAULT_EXPORT_FILE_NAME;
  }
}

/** 下載修繕紀錄 PDF（#1107）。用 fetch 取檔，伺服器回 JSON 錯誤時回原因文字，頁面不跳走。 */
export async function downloadRepairExport(caseId: string): Promise<ApiResult<{ blob: Blob; fileName: string }>> {
  let res: Response;
  try {
    res = await fetch(repairExportDownloadUrl(caseId));
  } catch {
    return { ok: false, status: 0, code: null, message: repairErrorText(null) };
  }
  if (!res.ok) {
    let json: { error?: string; code?: string } = {};
    try {
      json = await res.json();
    } catch {
      // 回應沒有 JSON 本文，用狀態碼判斷
    }
    return { ok: false, status: res.status, code: json.code ?? null, message: repairErrorText(json.code ?? null, json.error, res.status) };
  }
  try {
    return { ok: true, data: { blob: await res.blob(), fileName: fileNameOf(res.headers.get('Content-Disposition')) } };
  } catch {
    // 本文讀到一半斷線
    return { ok: false, status: 0, code: null, message: repairErrorText(null) };
  }
}
