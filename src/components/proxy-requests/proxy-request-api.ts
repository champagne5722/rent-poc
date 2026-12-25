// 代辦申請業者端畫面的 API 呼叫（MIL-258 畫面段甲）。只呼叫既有的 route，不改資料層：
// POST /api/proxy-requests、POST /api/mandate-requests/[id]/transcript、POST|DELETE /api/proxy-requests/[id]/link。
// 確認連結的明碼只在建立與重發的回應出現。呼叫端把它放在記憶體，不寫入儲存空間，離開頁面就沒有第二次。

import { PROXY_REQUEST_TEXT as T } from '@/lib/labels/proxy-request-labels';
import type { MandateRequestKind } from '@/lib/types';
import type { ProxyRequestView } from '@/lib/proxy-requests/proxy-request-view';

export type ApiResult<D> = { ok: true; data: D } | { ok: false; message: string; code?: string; field?: string };

interface ErrorBody {
  error?: string;
  code?: string;
  field?: string;
}

/** 建立與重發的回應多一個站內路徑。路徑裡有碼，不得寫進 log。 */
export interface ProxyRequestCreatedData extends ProxyRequestView {
  link_path: string;
}

export interface ProxyLinkReissuedData {
  id: string;
  link_path: string;
  link_expires_at: string;
}

async function call<D>(input: string, init: RequestInit, failure: string): Promise<ApiResult<D>> {
  try {
    const res = await fetch(input, init);
    const json = (await res.json().catch(() => ({}))) as { data?: D } & ErrorBody;
    if (!res.ok || json.data === undefined) {
      return { ok: false, message: json.error ?? failure, code: json.code, field: json.field };
    }
    return { ok: true, data: json.data };
  } catch {
    // 不記錄例外內容：網址與回應可能帶有碼
    return { ok: false, message: T.networkError };
  }
}

export function createProxyRequestCall(body: {
  kind: MandateRequestKind;
  owner_name: string;
  /** 代填的物件資料。伺服器端用登錄物件的規則重新驗證，所以這裡不限定型別。 */
  draft: Record<string, unknown>;
}): Promise<ApiResult<ProxyRequestCreatedData>> {
  return call<ProxyRequestCreatedData>(
    '/api/proxy-requests',
    { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) },
    T.createFailed,
  );
}

/** 代傳謄本沿用一般申請的 route。代辦申請也是 registry.mandate_requests 的一列，申請必須屬於這個業者組織。 */
export function uploadProxyTranscript(id: string, body: FormData): Promise<ApiResult<{ id: string; file_name: string }>> {
  return call<{ id: string; file_name: string }>(
    `/api/mandate-requests/${encodeURIComponent(id)}/transcript`,
    { method: 'POST', body },
    T.transcriptUploadFailed,
  );
}

export function reissueProxyLinkCall(id: string): Promise<ApiResult<ProxyLinkReissuedData>> {
  return call<ProxyLinkReissuedData>(`/api/proxy-requests/${encodeURIComponent(id)}/link`, { method: 'POST' }, T.actionFailed);
}

export function revokeProxyLinkCall(id: string): Promise<ApiResult<{ id: string; link_revoked: boolean }>> {
  return call<{ id: string; link_revoked: boolean }>(`/api/proxy-requests/${encodeURIComponent(id)}/link`, { method: 'DELETE' }, T.actionFailed);
}

/** 請屋主補填戶籍地址、通訊地址與聯絡電話（MIL-265）。回補填連結，明碼只在這次回應出現。 */
export function issueProxyContactLinkCall(id: string): Promise<ApiResult<ProxyLinkReissuedData>> {
  return call<ProxyLinkReissuedData>(`/api/proxy-requests/${encodeURIComponent(id)}/contact-link`, { method: 'POST' }, T.actionFailed);
}
