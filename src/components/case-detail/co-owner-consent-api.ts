import { parseConsentList, parseRoster, uploadFailure, withdrawFailureText, noticeFailureText, type FailureView } from '@/lib/co-owner-consent/panel-text';
import { NOTICE_STALE_TEXT, isNoticeStale } from '@/lib/labels/consent-notice-labels';
import type { CoOwnerConsentList, PropertyOwnershipRoster } from '@/lib/types';

// 案件詳情共有人同意區的網路呼叫（#1052）。用既有的 /api/contracts/[id]/co-owner-consents 與底下的路徑，不新增 API。
// 失敗一律回固定文字（lib/co-owner-consent/panel-text.ts），不顯示伺服端的訊息。

const base = (contractId: string) => `/api/contracts/${encodeURIComponent(contractId)}/co-owner-consents`;
const codeOf = (json: unknown): unknown => (typeof json === 'object' && json !== null ? (json as { code?: unknown }).code : undefined);

export type LoadResult<T> = { ok: true; value: T } | { ok: false; hidden: boolean };

export async function loadConsentList(contractId: string): Promise<LoadResult<CoOwnerConsentList>> {
  try {
    const res = await fetch(base(contractId));
    // 身分只能查看（403）或不是自己的合約（404）：沒有這一區可看
    if (res.status === 403 || res.status === 404) return { ok: false, hidden: true };
    const parsed = res.ok ? parseConsentList(await res.json().catch(() => null)) : null;
    return parsed ? { ok: true, value: parsed } : { ok: false, hidden: false };
  } catch (error) {
    console.error('讀取共有人同意書失敗', error);
    return { ok: false, hidden: false };
  }
}

export async function loadRoster(propertyId: string): Promise<PropertyOwnershipRoster | null> {
  try {
    const res = await fetch(`/api/properties/${encodeURIComponent(propertyId)}/ownership-roster`);
    return res.ok ? parseRoster(await res.json().catch(() => null)) : null;
  } catch (error) {
    console.error('讀取所有權部失敗', error);
    return null;
  }
}

/**
 * 重讀所有權部（#1216）。讀到時回新名單並清掉失敗；讀不到時 roster 是 null、failed 是 true，呼叫端留著畫面上的舊名單。
 * 「重新讀取」按鈕與上傳被擋下後的重讀都走這裡：畫面還留著舊名單時，只改失敗旗標不會再讀，所以必須明確呼叫。
 */
export async function rereadRoster(propertyId: string): Promise<{ roster: PropertyOwnershipRoster | null; failed: boolean }> {
  const roster = await loadRoster(propertyId);
  return { roster, failed: roster === null };
}

export type NoticeResult = { ok: true; list: CoOwnerConsentList } | { ok: false; text: string; stale: boolean };

export async function postNotice(contractId: string, decision: 'agree' | 'object', version: number): Promise<NoticeResult> {
  try {
    const res = await fetch(`${base(contractId)}/notice`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ decision, version }) });
    const json: unknown = await res.json().catch(() => null);
    if (isNoticeStale(res.status, json)) return { ok: false, text: NOTICE_STALE_TEXT, stale: true };
    const parsed = res.ok ? parseConsentList(json) : null;
    return parsed ? { ok: true, list: parsed } : { ok: false, text: noticeFailureText(res.status), stale: false };
  } catch (error) {
    console.error('告知表態失敗', error);
    return { ok: false, text: noticeFailureText(0), stale: false };
  }
}

export type UploadResult = { ok: true } | { ok: false; failure: FailureView };

export async function postUpload(contractId: string, body: FormData, maxBytes: number): Promise<UploadResult> {
  try {
    const res = await fetch(base(contractId), { method: 'POST', body });
    if (res.ok) return { ok: true };
    const json: unknown = await res.json().catch(() => null);
    return { ok: false, failure: uploadFailure(res.status, codeOf(json), maxBytes, 'contract') };
  } catch (error) {
    console.error('上傳共有人同意書失敗', error);
    return { ok: false, failure: uploadFailure(0, undefined, maxBytes, 'contract') };
  }
}

/** 撤下。409（已不在待核對）時伺服端的狀態已變，呼叫端要重讀清單，不留在確認視窗。 */
export type WithdrawResult = { ok: true } | { ok: false; text: string; reload: boolean };

export async function postWithdraw(contractId: string, consentId: string): Promise<WithdrawResult> {
  try {
    const res = await fetch(`${base(contractId)}/${encodeURIComponent(consentId)}/withdraw`, { method: 'POST' });
    if (res.ok) return { ok: true };
    const json: unknown = await res.json().catch(() => null);
    return { ok: false, text: withdrawFailureText(res.status, codeOf(json)), reload: res.status === 409 };
  } catch (error) {
    console.error('撤下共有人同意書失敗', error);
    return { ok: false, text: withdrawFailureText(0, undefined), reload: false };
  }
}
