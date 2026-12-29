// 系統外結算 API 的呼叫（MIL-243 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/settlement。
// 每個函式回 { ok: true, ... } 或 { ok: false, ... }，不丟例外。網路失敗時 status 是 0。

import type { SettlementRecord } from '@/lib/case-settlement/types';
import { settlementErrorText } from '@/lib/labels/case-settlement-labels';

export interface SettlementReadResult {
  record: SettlementRecord | null;
  canClose: boolean;
  /** 押金餘額不是 0：結案必須填未結原因（R2，#1038）。 */
  unsettledReasonRequired?: boolean;
  /** 能不能取消應收期別：有授權而且案件在結算中（#1182）。要和 terminationDate 一起判斷。 */
  canCancelPeriods?: boolean;
  /** 這次取消是業者的管理員代使用代辦帳號、不能登入的屋主做的（#1784）。 */
  cancelForOwner?: boolean;
  /** 提前終止的終止日（YYYY-MM-DD）；到期或沒有記錄是 null（#1182）。 */
  terminationDate?: string | null;
}

/** 讀紀錄。404 與其他錯誤都回 { ok: false }，畫面不顯示這一區。 */
export type GetSettlementResult = { ok: true; data: SettlementReadResult } | { ok: false; status: number };

export type RecordSettlementApiResult =
  | { ok: true; record: SettlementRecord; unsettledDeposit: boolean }
  | {
      ok: false;
      status: number;
      code: string | null;
      message: string;
      /** open_subleases 才有。 */
      subleases?: { ids: string[]; total: number };
    };

export const settlementUrl = (caseId: string) => `/api/cases/${caseId}/settlement`;
export const settlementEvidenceUrl = (caseId: string) => `${settlementUrl(caseId)}/evidence`;

export async function getSettlement(caseId: string): Promise<GetSettlementResult> {
  let res: Response;
  try {
    res = await fetch(settlementUrl(caseId));
  } catch {
    return { ok: false, status: 0 };
  }
  if (!res.ok) return { ok: false, status: res.status };
  try {
    const json = (await res.json()) as { data?: SettlementRecord | null; meta?: { canClose?: boolean; unsettledReasonRequired?: boolean; canCancelPeriods?: boolean; cancelForOwner?: boolean; terminationDate?: unknown } };
    const meta = json.meta;
    return {
      ok: true,
      data: {
        record: json.data ?? null,
        canClose: meta?.canClose === true,
        unsettledReasonRequired: meta?.unsettledReasonRequired === true,
        canCancelPeriods: meta?.canCancelPeriods === true,
        cancelForOwner: meta?.cancelForOwner === true,
        terminationDate: typeof meta?.terminationDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(meta.terminationDate) ? meta.terminationDate : null,
      },
    };
  } catch {
    return { ok: false, status: res.status };
  }
}

/** 記錄系統外結算並結案。body 是 multipart，不設 Content-Type，讓瀏覽器帶 boundary。 */
export async function recordSettlement(caseId: string, body: FormData): Promise<RecordSettlementApiResult> {
  let res: Response;
  try {
    res = await fetch(settlementUrl(caseId), { method: 'POST', body });
  } catch {
    return { ok: false, status: 0, code: null, message: settlementErrorText(0, null) };
  }
  let json: {
    data?: { record: SettlementRecord; unsettledDeposit: boolean };
    error?: string;
    code?: string;
    subleaseCaseIds?: string[];
    total?: number;
  } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (res.ok && json.data) return { ok: true, record: json.data.record, unsettledDeposit: json.data.unsettledDeposit };
  const code = json.code ?? null;
  const failure: Extract<RecordSettlementApiResult, { ok: false }> = { ok: false, status: res.status, code, message: settlementErrorText(res.status, code, json.error) };
  if (code === 'open_subleases' && Array.isArray(json.subleaseCaseIds)) {
    failure.subleases = { ids: json.subleaseCaseIds, total: typeof json.total === 'number' ? json.total : json.subleaseCaseIds.length };
  }
  return failure;
}
