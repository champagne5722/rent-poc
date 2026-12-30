// 點交 API 的呼叫（MIL-135、MIL-136 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/inspections 與 /api/cases/[id]/move-out。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。

import type { DemandNoticeInput, DraftPatch } from '@/lib/inspection-records/content';
import type { InspectionListMeta, InspectionPhoto, InspectionSupplement, InspectionView } from '@/lib/inspection-records/types';
import { inspectionErrorText, moveOutActionErrorText, reevaluateFailureText, type InspectionKind } from '@/lib/labels/inspection-labels';

export type ApiResult<T, M = never> = { ok: true; data: T; meta?: M } | { ok: false; status: number; code: string | null; message: string };

export async function call<T, M = never>(url: string, init?: RequestInit, errorText: (code: string | null, serverMessage?: string) => string = (code, serverMessage) => inspectionErrorText(code, serverMessage)): Promise<ApiResult<T, M>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0, code: null, message: inspectionErrorText(null) };
  }
  let json: { data?: T; meta?: M; error?: string; code?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: errorText(code, json.error) };
  }
  return json.meta === undefined ? { ok: true, data: json.data as T } : { ok: true, data: json.data as T, meta: json.meta };
}

/** 業者端的 API 根路徑。承租人端用 TENANT_API_ROOT（src/components/tenant/tenant-inspection-api.ts），兩邊的子路徑相同。 */
export const ORG_API_ROOT = '/api/cases';
const apiBase = (root: string, caseId: string) => `${root}/${caseId}/inspections`;
const base = (caseId: string) => apiBase(ORG_API_ROOT, caseId);
const JSON_HEADERS = { 'Content-Type': 'application/json' };

export const listInspections = (caseId: string) => call<InspectionView[], InspectionListMeta>(base(caseId));

export const createInspection = (caseId: string, kind: InspectionKind) =>
  call<InspectionView>(base(caseId), { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ kind }) }, (code, message) => inspectionErrorText(code, message, kind));

export const createMoveIn = (caseId: string) => createInspection(caseId, 'move_in');

const moveOutBase = (caseId: string) => `/api/cases/${caseId}/move-out`;

/** 發起退租回應的轉租通知提醒（#1038 R12）。只有屋主提前終止包租時有值。 */
export interface StartMoveOutNotice {
  deadline: string;
  subleaseCaseIds: string[];
  total: number;
}

/** 發起退租的本文（#1038）。結束原因選填；沒有本文時照舊發起。 */
export type StartMoveOutBody =
  | { endReason: 'expiry' }
  | { endReason: 'early_termination'; terminationDate: string; reason: string; terminatedByLessor?: boolean; knownOn?: string };

/** 發起退租：案件從生效中進入退租中，可同時記下結束原因。 */
export const startMoveOut = (caseId: string, body?: StartMoveOutBody) =>
  call<{ state: string; subleaseNotice?: StartMoveOutNotice | null }>(
    moveOutBase(caseId),
    body ? { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(body) } : { method: 'POST' },
    (code, message) => moveOutActionErrorText('start', code, message),
  );

/** 取消退租：案件回到生效中。退租點交已送出時伺服器會拒絕。 */
export const cancelMoveOut = (caseId: string) =>
  call<{ state: string }>(`${moveOutBase(caseId)}/cancel`, { method: 'POST' }, (code, message) => moveOutActionErrorText('cancel', code, message));

/**
 * 重新檢查退租進度（#1720）：退租點交已完成、案件卻還在退租中時，照現有規則重新評估一次，成立就進結算中。
 * 前提不足時伺服器回 409 prerequisites_missing 與 missing（缺什麼的代碼），訊息寫明缺什麼。
 */
export async function reevaluateMoveOut(caseId: string): Promise<ApiResult<{ state: string; via: string }>> {
  let res: Response;
  try {
    res = await fetch(`${moveOutBase(caseId)}/reevaluate`, { method: 'POST' });
  } catch {
    return { ok: false, status: 0, code: null, message: inspectionErrorText(null) };
  }
  let json: { data?: { state: string; via: string }; error?: string; code?: string; missing?: string } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: reevaluateFailureText(code, json.missing, json.error) };
  }
  return { ok: true, data: json.data as { state: string; via: string } };
}

/** 記催告。只增不改。 */
export const addDemandNotice = (caseId: string, inspectionId: string, notice: DemandNoticeInput) =>
  call<{ view: InspectionView; noticeId: string }>(
    `${base(caseId)}/${inspectionId}/demand-notices`,
    { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify(notice) },
    (code, message) => inspectionErrorText(code, message, 'move_out'),
  );

/** 標記視為完成。所定期限是否相當由出租人自己判斷，伺服器只檢查期限已屆至。 */
export const deemComplete = (caseId: string, inspectionId: string) =>
  call<{ view: InspectionView; noticeId: string; caseAdvanced: boolean }>(
    `${base(caseId)}/${inspectionId}/deem-complete`,
    { method: 'POST' },
    (code, message) => inspectionErrorText(code, message, 'move_out'),
  );

export const saveDraft = (caseId: string, inspectionId: string, patch: DraftPatch) =>
  call<InspectionView>(`${base(caseId)}/${inspectionId}`, { method: 'PATCH', headers: JSON_HEADERS, body: JSON.stringify(patch) });

export const submitInspection = (caseId: string, inspectionId: string) =>
  call<InspectionView>(`${base(caseId)}/${inspectionId}/submit`, { method: 'POST' });

/** 記錄現場確認（R6，#1035）。權限沿用 inspection.record；全部承租人確認後紀錄才完成，caseAdvanced 為 true 代表案件已進結算中。 */
export const confirmOnSite = (caseId: string, inspectionId: string, partyId: string) =>
  call<{ view: InspectionView; alreadyConfirmed: boolean; completed: boolean; caseAdvanced: boolean }>(`${base(caseId)}/${inspectionId}/on-site-confirm`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify({ partyId }),
  });

export function uploadDraftPhoto(caseId: string, inspectionId: string, file: File, options: { rowNo: number | null; caption: string }) {
  const form = new FormData();
  form.set('photo', file);
  if (options.rowNo !== null) form.set('rowNo', String(options.rowNo));
  if (options.caption.trim() !== '') form.set('caption', options.caption.trim());
  return call<InspectionPhoto>(`${base(caseId)}/${inspectionId}/photos`, { method: 'POST', body: form });
}

export const removeDraftPhoto = (caseId: string, inspectionId: string, photoId: string) =>
  call<{ id: string }>(`${base(caseId)}/${inspectionId}/photos/${photoId}`, { method: 'DELETE' });

export interface AddSupplementOptions {
  /** API 根路徑。預設是業者端的 /api/cases，承租人端傳 /api/tenant/cases。 */
  root?: string;
  /** 承租人標示不同意時傳 disagree。不傳時請求本文沒有 stance 欄位，與原本相同。 */
  stance?: 'note' | 'disagree';
}

/** 補充紀錄。沒有照片送 JSON，有照片送 multipart（欄位名 photo，最多 3 張）。 */
export function addSupplement(caseId: string, inspectionId: string, body: string, files: File[], options: AddSupplementOptions = {}) {
  const url = `${apiBase(options.root ?? ORG_API_ROOT, caseId)}/${inspectionId}/supplements`;
  const stance = options.stance === undefined ? {} : { stance: options.stance };
  if (files.length === 0) return call<{ supplement: InspectionSupplement; photos: InspectionPhoto[] }>(url, { method: 'POST', headers: JSON_HEADERS, body: JSON.stringify({ body, ...stance }) });
  const form = new FormData();
  form.set('body', body);
  if (options.stance !== undefined) form.set('stance', options.stance);
  for (const file of files) form.append('photo', file);
  return call<{ supplement: InspectionSupplement; photos: InspectionPhoto[] }>(url, { method: 'POST', body: form });
}

/** 照片網址。root 預設是業者端的 /api/cases，承租人端傳 /api/tenant/cases。 */
export const photoUrl = (caseId: string, inspectionId: string, photoId: string, root: string = ORG_API_ROOT): string => `${apiBase(root, caseId)}/${inspectionId}/photos/${photoId}`;
export { apiBase as inspectionsApiBase };
