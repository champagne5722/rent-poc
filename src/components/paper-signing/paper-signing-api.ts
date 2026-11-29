// 紙本簽署業者端 API 的呼叫（MIL-250 畫面段甲）。畫面只透過這裡呼叫 /api/contracts/[id]/paper-signing 底下的 route。
// 回 { ok: true, data } 或 { ok: false, status, code, message }，不丟例外。網路失敗時 status 是 0。
// 錯誤文字用固定句（paperErrorText），不顯示伺服器的原文。回應形狀的型別取自 API 的組裝函式，不另寫一份。

import type { linkJson, statusJson, warningJson } from '@/lib/paper-signing/host-view';
import { paperErrorText } from '@/lib/labels/paper-signing-labels';

export type PaperStatusData = ReturnType<typeof statusJson>;
export type PaperSeatData = PaperStatusData['seats'][number];
export type PaperIssuedLinkData = ReturnType<typeof linkJson>;
export type PaperWarningData = ReturnType<typeof warningJson>;

export interface PaperUploadData {
  paper_signing_id: string;
  signed_on: string;
  scan: { byte_size: number; sha256: string };
  links: PaperIssuedLinkData[];
  warnings: PaperWarningData[];
}

export type PaperResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string | null; message: string };

async function call<T>(path: string, init: RequestInit): Promise<PaperResult<T>> {
  let res: Response;
  try {
    res = await fetch(path, { cache: 'no-store', ...init });
  } catch {
    return { ok: false, status: 0, code: null, message: paperErrorText(0, null) };
  }
  let json: { data?: T; code?: unknown } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok || json.data === undefined) {
    const code = typeof json.code === 'string' ? json.code : null;
    return { ok: false, status: res.status, code, message: paperErrorText(res.status, code) };
  }
  return { ok: true, data: json.data };
}

const base = (contractId: string) => `/api/contracts/${contractId}/paper-signing`;

/** 讀紙本簽署的狀態。線上送簽的合約回 409，code 是 not_paper_task。 */
export function readPaperStatus(contractId: string): Promise<PaperResult<PaperStatusData>> {
  return call<PaperStatusData>(base(contractId), { method: 'GET' });
}

export interface PaperUploadInput {
  file: File;
  signedOn: string;
  declarationVersion: string;
}

/** 上傳掃描檔。三項聲明在畫面已全部勾選才會呼叫，這裡固定帶 true。 */
export function uploadPaperScan(contractId: string, input: PaperUploadInput): Promise<PaperResult<PaperUploadData>> {
  const form = new FormData();
  form.set('file', input.file);
  form.set('signed_on', input.signedOn);
  form.set('declared_scan_complete', 'true');
  form.set('declared_counterparty_informed', 'true');
  form.set('declared_authorized', 'true');
  form.set('declaration_version', input.declarationVersion);
  return call<PaperUploadData>(base(contractId), { method: 'POST', body: form });
}

/** 替一位對方重發確認連結。舊連結立刻作廢。新連結的明碼只在這次回應。 */
export function reissueSeatLink(contractId: string, signerId: string): Promise<PaperResult<PaperIssuedLinkData>> {
  return call<PaperIssuedLinkData>(`${base(contractId)}/seats/${signerId}/link`, { method: 'POST' });
}

/** 作廢一個確認連結。 */
export function revokeConfirmationLink(
  contractId: string,
  confirmationId: string,
): Promise<PaperResult<{ confirmation_id: string; signer_id: string }>> {
  return call(`${base(contractId)}/confirmations/${confirmationId}/revoke`, { method: 'POST' });
}
