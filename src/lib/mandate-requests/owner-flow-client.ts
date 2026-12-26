// 屋主處理申請的 API 呼叫與結果判讀（#1538）。舊的後台申請詳情（OwnerRequestFlow）與屋主連結頁的官方版畫面共用這一份。
// 沒有畫面元件：成功與失敗的提示、二次確認與焦點由各自的畫面處理。呼叫的網址與請求內容與換畫面之前相同。

import { NOTICE_STALE_TEXT, hasNoticeVersion, isNoticeStale } from '../labels/consent-notice-labels';
import type { MandateRequestDraft, OwnerMandateRequest, OwnerUnitOptions } from '../types';
import { PROPERTY_NOT_ESTABLISHED_MESSAGE } from './messages';
import { principalNoticeRequired } from './principal-notice';
import { decisionErrorReloads, decisionErrorText, draftBuildingNo } from './view';

interface ApiBody {
  error?: string;
  code?: string;
  data?: { request?: OwnerMandateRequest } & Record<string, unknown>;
}

export const NETWORK_RETRY_TEXT = '網路發生問題。請檢查連線後再按一次。';
export const CLAIM_EXPIRED_TEXT = '登入已失效，請重新登入';
export const CLAIM_FAILED_TEXT = '綁定失敗，請稍後再試';
export const CLAIM_NETWORK_TEXT = '網路發生問題，請檢查連線後再試';
const JSON_HEADERS = { 'Content-Type': 'application/json' };

// ---------------------------------------------------------------------------
// 登入後綁定連結

export type ClaimState =
  | { phase: 'idle' | 'claiming' }
  | { phase: 'invalid' }
  | { phase: 'error'; message: string; code?: string }
  | { phase: 'done'; request: OwnerMandateRequest };

/** POST /api/mandate-requests/link/<碼>/claim。ownerName 是第一次使用時建立屋主帳號的名稱，已有帳號傳 null。 */
export async function claimLink(code: string, ownerName: string | null): Promise<ClaimState> {
  try {
    const res = await fetch(`/api/mandate-requests/link/${encodeURIComponent(code)}/claim`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(ownerName === null ? {} : { owner_name: ownerName }),
    });
    const json = (await res.json().catch(() => ({}))) as ApiBody;
    if (res.ok && json.data?.request) return { phase: 'done', request: json.data.request };
    if (res.status === 404) return { phase: 'invalid' };
    if (res.status === 401) return { phase: 'error', message: CLAIM_EXPIRED_TEXT, code: 'unauthenticated' };
    return { phase: 'error', message: json.error ?? CLAIM_FAILED_TEXT, code: json.code };
  } catch {
    return { phase: 'error', message: CLAIM_NETWORK_TEXT };
  }
}

// ---------------------------------------------------------------------------
// 讀取

/** 屋主的租賃單位選單與狀態。讀不到時回 null，選單維持目前的內容，使用者重新整理頁面即可。 */
export async function fetchUnitOptions(): Promise<OwnerUnitOptions | null> {
  try {
    const res = await fetch('/api/mandate-requests/unit-options');
    if (!res.ok) return null;
    const json = (await res.json()) as { data?: OwnerUnitOptions };
    return json.data ?? null;
  } catch {
    return null;
  }
}

/** 重新讀這份申請。讀不到回 null。 */
export async function fetchOwnerRequest(id: string): Promise<OwnerMandateRequest | null> {
  const res = await fetch(`/api/mandate-requests/${encodeURIComponent(id)}`);
  if (!res.ok) return null;
  const json = (await res.json()) as { data?: OwnerMandateRequest };
  return json.data ?? null;
}

// ---------------------------------------------------------------------------
// 確認代填資料

export type TranscriptOutcome = 'forwarded' | 'not_forwarded' | 'declined' | 'none';

export const TRANSCRIPT_OUTCOME_TEXT: Record<TranscriptOutcome, string | null> = {
  forwarded: '業者代傳的謄本已轉成你的謄本，送平台核對。核對完成後，會用站內通知告訴你。',
  not_forwarded: '業者代傳的謄本沒有轉入。需要核對時，請自己上傳謄本。',
  declined: '你選了不同意，謄本不會轉給平台。需要核對時，請自己上傳謄本。',
  none: null,
};

export type ConfirmDraftOutcome =
  | { kind: 'ok'; unitId: string | undefined; existing: boolean; transcript: TranscriptOutcome }
  /** 告知已更新：畫面要重讀申請，再顯示固定文字。不自動重送。 */
  | { kind: 'stale'; message: string }
  | { kind: 'failed'; message: string };

/** 送出的版本是畫面顯示的那份告知的版本（MIL-262）。沒有告知版本時不送，回 null。 */
export async function confirmDraft(requestId: string, consent: 'agree' | 'decline', version: unknown): Promise<ConfirmDraftOutcome | null> {
  if (!hasNoticeVersion(version)) return null;
  try {
    const res = await fetch(`/api/mandate-requests/${encodeURIComponent(requestId)}/confirm-draft`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ consent, version }),
    });
    const json = (await res.json().catch(() => ({}))) as ApiBody & {
      data?: { rental_unit_id?: string; existing?: boolean; already_confirmed?: boolean; transcript?: TranscriptOutcome };
    };
    if (isNoticeStale(res.status, json)) return { kind: 'stale', message: NOTICE_STALE_TEXT };
    if (!res.ok || !json.data) return { kind: 'failed', message: `${json.error ?? '確認失敗'}。請稍後再按一次。` };
    return { kind: 'ok', unitId: json.data.rental_unit_id, existing: json.data.existing === true, transcript: json.data.transcript ?? 'none' };
  } catch (error) {
    console.error('申請操作失敗', error);
    return { kind: 'failed', message: NETWORK_RETRY_TEXT };
  }
}

// ---------------------------------------------------------------------------
// 送出、收回、結束

export type SubmitOutcome =
  | { kind: 'ok'; request: OwnerMandateRequest }
  /** 別的視窗改過告知的同意：顯示訊息，重新讀告知狀態。 */
  | { kind: 'notice_required'; message: string }
  /** 物件還沒成立（例如核對在別的視窗被撤銷）：顯示訊息，重讀進度與選單，已選的單位清掉。 */
  | { kind: 'not_established'; message: string }
  | { kind: 'failed'; message: string };

export async function submitRequest(requestId: string, unitIds: readonly string[]): Promise<SubmitOutcome> {
  try {
    const res = await fetch(`/api/mandate-requests/${encodeURIComponent(requestId)}/submit`, {
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({ unit_ids: unitIds }),
    });
    const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiBody;
    if (res.ok && json.data) return { kind: 'ok', request: json.data };
    if (principalNoticeRequired(json.code)) return { kind: 'notice_required', message: `${json.error ?? '送出失敗'}。` };
    if (json.code === 'property_not_established') return { kind: 'not_established', message: `${json.error ?? PROPERTY_NOT_ESTABLISHED_MESSAGE}。` };
    return { kind: 'failed', message: `${json.error ?? '送出失敗'}。` };
  } catch (error) {
    console.error('申請操作失敗', error);
    return { kind: 'failed', message: NETWORK_RETRY_TEXT };
  }
}

export type WithdrawOutcome = { kind: 'ok'; request: OwnerMandateRequest } | { kind: 'failed'; message: string };

export async function withdrawRequest(requestId: string): Promise<WithdrawOutcome> {
  try {
    const res = await fetch(`/api/mandate-requests/${encodeURIComponent(requestId)}/withdraw`, { method: 'POST' });
    const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiBody;
    if (!res.ok || !json.data) return { kind: 'failed', message: `${json.error ?? '收回失敗'}。` };
    return { kind: 'ok', request: json.data };
  } catch (error) {
    console.error('申請操作失敗', error);
    return { kind: 'failed', message: NETWORK_RETRY_TEXT };
  }
}

export type EndOutcome = { kind: 'ok'; request: OwnerMandateRequest } | { kind: 'failed'; message: string; reload: boolean };

export async function endRequest(requestId: string): Promise<EndOutcome> {
  try {
    const res = await fetch(`/api/mandate-requests/${encodeURIComponent(requestId)}/end`, { method: 'POST' });
    const json = (await res.json().catch(() => ({}))) as { data?: OwnerMandateRequest } & ApiBody;
    if (!res.ok || !json.data) return { kind: 'failed', message: decisionErrorText(json.code, json.error, '結束失敗'), reload: decisionErrorReloads(json.code) };
    return { kind: 'ok', request: json.data };
  } catch (error) {
    console.error('申請操作失敗', error);
    return { kind: 'failed', message: NETWORK_RETRY_TEXT, reload: false };
  }
}

// ---------------------------------------------------------------------------
// 代填資料的列

export interface DraftRow {
  key: string;
  label: string;
  value: string;
}

/** 業者代填的物件資料：名稱與地址一定列；建號、型態、坪數、預設租金、備註有值才列。 */
export function draftRows(draft: MandateRequestDraft): DraftRow[] {
  const building = draftBuildingNo(draft);
  const rows: DraftRow[] = [
    { key: 'name', label: '物件名稱', value: draft.name },
    { key: 'address', label: '地址', value: draft.address },
  ];
  if (building) rows.push({ key: 'building', label: '建號', value: building });
  if (draft.type) rows.push({ key: 'type', label: '型態', value: draft.type });
  if (draft.size != null) rows.push({ key: 'size', label: '坪數', value: `${draft.size} 坪` });
  if (draft.default_rent != null) rows.push({ key: 'rent', label: '預設租金', value: `${draft.default_rent.toLocaleString('zh-TW')} 元/月` });
  if (draft.note) rows.push({ key: 'note', label: '備註', value: draft.note });
  return rows;
}
