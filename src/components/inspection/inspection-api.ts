// 入住點交 API 的呼叫（MIL-135 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/inspections。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。

import type { DraftPatch } from '@/lib/inspection-records/content';
import type { InspectionPhoto, InspectionSupplement, InspectionView } from '@/lib/inspection-records/types';
import { inspectionErrorText } from '@/lib/labels/inspection-labels';

export type ApiResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

async function call<T>(url: string, init?: RequestInit): Promise<ApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0, code: null, message: inspectionErrorText(null) };
  }
  let json: { data?: T; error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: inspectionErrorText(code, json.error) };
  }
  return { ok: true, data: json.data as T };
}

const base = (caseId: string) => `/api/cases/${caseId}/inspections`;
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export const listInspections = (caseId: string) => call<InspectionView[]>(base(caseId));

export const createMoveIn = (caseId: string) =>
  call<InspectionView>(base(caseId), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ kind: 'move_in' }) });

export const saveDraft = (caseId: string, inspectionId: string, patch: DraftPatch) =>
  call<InspectionView>(`${base(caseId)}/${inspectionId}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) });

export const submitInspection = (caseId: string, inspectionId: string) =>
  call<InspectionView>(`${base(caseId)}/${inspectionId}/submit`, { method: 'POST' });

export function uploadDraftPhoto(caseId: string, inspectionId: string, file: File, options: { rowNo: number | null; caption: string }) {
  const form = new FormData();
  form.set('photo', file);
  if (options.rowNo !== null) form.set('rowNo', String(options.rowNo));
  if (options.caption.trim() !== '') form.set('caption', options.caption.trim());
  return call<InspectionPhoto>(`${base(caseId)}/${inspectionId}/photos`, { method: 'POST', body: form });
}

export const removeDraftPhoto = (caseId: string, inspectionId: string, photoId: string) =>
  call<{ id: string }>(`${base(caseId)}/${inspectionId}/photos/${photoId}`, { method: 'DELETE' });

/** 出租人的補充紀錄。沒有照片送 JSON，有照片送 multipart（欄位名 photo，最多 3 張）。 */
export function addSupplement(caseId: string, inspectionId: string, body: string, files: File[]) {
  const url = `${base(caseId)}/${inspectionId}/supplements`;
  if (files.length === 0) return call<{ supplement: InspectionSupplement; photos: InspectionPhoto[] }>(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ body }) });
  const form = new FormData();
  form.set('body', body);
  for (const file of files) form.append('photo', file);
  return call<{ supplement: InspectionSupplement; photos: InspectionPhoto[] }>(url, { method: 'POST', body: form });
}

export const photoUrl = (caseId: string, inspectionId: string, photoId: string): string => `${base(caseId)}/${inspectionId}/photos/${photoId}`;
