// 點交證明 API 的呼叫（MIL-138 畫面段）。畫面只透過這裡呼叫 /api/cases/[id]/inspections/[inspectionId]/certificates。
// 每個函式回 { ok: true, data } 或 { ok: false, status, code, message, reasons }，不丟例外。網路失敗時 status 是 0。
// 不沿用 inspection-api.ts 的 call：送簽被檢查擋下時，400 的本文有 reasons，那個 call 不收。

import type { InspectionCertificateView } from '@/lib/inspection-certificates/types';
import { certificateErrorText } from '@/lib/labels/certificate-labels';
import type { SeatOptions } from '@/lib/practitioner-assignment/service';
import type { SendBlockReason, SendNotice } from '@/lib/send-preconditions';

/** 送簽時指派的專任管理人員。席位由規則表決定，所以不帶 slot。 */
export interface PractitionerChoice {
  entityId: string;
  practitionerId: string;
  partySignerId: string | null;
}

/** 送簽前檢查的原因。與伺服器的 SendBlockReason 同形，coOwnerConsent 只出現在合約，這裡不用。 */
export type CertificateBlockReason = Pick<SendBlockReason, 'message' | 'seatRuleId'> & { code: string };

export interface CertificateSigner {
  role: 'party_a' | 'party_b' | 'practitioner';
  /** 法定稱謂，伺服器依案件種類帶入。 */
  title: string;
  name: string;
}

export interface CertificateCheckResult {
  ok: boolean;
  sendable: boolean;
  reasons: CertificateBlockReason[];
  notices: SendNotice[];
  signers: CertificateSigner[];
}

export type CertificateApiResult<T> =
  | { ok: true; data: T }
  | { ok: false; status: number; code: string | null; message: string; reasons: CertificateBlockReason[] };

const JSON_HEADERS = { 'Content-Type': 'application/json' };

async function call<T>(url: string, init?: RequestInit): Promise<CertificateApiResult<T>> {
  let res: Response;
  try {
    res = await fetch(url, init);
  } catch {
    return { ok: false, status: 0, code: null, message: certificateErrorText(null, null, 0), reasons: [] };
  }
  let json: { data?: T; error?: string; code?: string; reasons?: CertificateBlockReason[] } = {};
  try {
    json = await res.json();
  } catch {
    // 回應沒有 JSON 本文，用狀態碼判斷
  }
  if (!res.ok) {
    const code = json.code ?? null;
    return { ok: false, status: res.status, code, message: certificateErrorText(code, json.error, res.status), reasons: Array.isArray(json.reasons) ? json.reasons : [] };
  }
  return { ok: true, data: json.data as T };
}

const base = (caseId: string, inspectionId: string) => `/api/cases/${caseId}/inspections/${inspectionId}/certificates`;
const one = (caseId: string, inspectionId: string, certId: string) => `${base(caseId, inspectionId)}/${certId}`;
const practitionerBody = (practitioner: PractitionerChoice | null) => JSON.stringify(practitioner ? { practitioner } : {});

/** 這筆點交紀錄的證明，由新到舊。 */
export const listCertificates = (caseId: string, inspectionId: string) => call<InspectionCertificateView[]>(base(caseId, inspectionId));

export const generateCertificate = (caseId: string, inspectionId: string) => call<InspectionCertificateView>(base(caseId, inspectionId), { method: 'POST' });

/** 送簽前檢查，不送簽。沒有人選（null）時伺服器沿用合約上的專任管理人員。 */
export const checkCertificate = (caseId: string, inspectionId: string, certId: string, practitioner: PractitionerChoice | null) =>
  call<CertificateCheckResult>(`${one(caseId, inspectionId, certId)}/check`, { method: 'POST', headers: JSON_HEADERS, body: practitionerBody(practitioner) });

/** 送簽。檢查不通過時回 ok: false，reasons 是全部原因。 */
export const sendCertificate = (caseId: string, inspectionId: string, certId: string, practitioner: PractitionerChoice | null) =>
  call<{ id: string; mock: boolean; notices: SendNotice[] }>(`${one(caseId, inspectionId, certId)}/send`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: practitionerBody(practitioner),
  });

/** 簽署中是撤回，尚未送簽是放棄。兩者同一支 route。 */
export const voidCertificate = (caseId: string, inspectionId: string, certId: string) =>
  call<{ id: string; state: 'lapsed' }>(`${one(caseId, inspectionId, certId)}/void`, { method: 'POST' });

/** 專任管理人員的候選清單。只有尚未送簽的證明讀得到。 */
export const loadPractitionerOptions = (caseId: string, inspectionId: string, certId: string) =>
  call<SeatOptions>(`${one(caseId, inspectionId, certId)}/practitioner-options`);

/** 預覽 PDF 與已簽 PDF 是檔案下載，畫面用連結，不經 fetch。 */
export const certificatePreviewUrl = (caseId: string, inspectionId: string, certId: string): string => `${one(caseId, inspectionId, certId)}/pdf`;
export const certificateSignedPdfUrl = (caseId: string, inspectionId: string, certId: string): string => `${one(caseId, inspectionId, certId)}/signed-pdf`;

/** 簽署模式與進度（MIL-267）。mode 是 mock 時畫面給模擬簽署按鈕，live 時給「取得簽署連結」。不含簽署人的 email。 */
export interface CertificateSigningInfo {
  mode: 'mock' | 'live';
  currentSigner: { role: 'party_a' | 'party_b' | 'practitioner'; name: string } | null;
  pendingCount: number;
}

export const getCertificateSigning = (caseId: string, inspectionId: string, certId: string) =>
  call<CertificateSigningInfo>(`${one(caseId, inspectionId, certId)}/signing`);

/** 向簽署服務商現查當前簽署人的連結。email 沒收到時的備案，與合約頁的同名功能同一套簽署模組。 */
export const getCertificateSignLink = (caseId: string, inspectionId: string, certId: string) =>
  call<{ role: string; name: string; email: string; signLink: string }>(`${one(caseId, inspectionId, certId)}/sign-link`);

/** 僅 mock 模式：模擬簽署事件，與合約的模擬簽署走同一個簽署模組。 */
export const simulateCertificateSigning = (caseId: string, inspectionId: string, certId: string, event: 'signed' | 'completed' | 'declined', reason?: string) =>
  call<{ id: string; status: string }>(`${one(caseId, inspectionId, certId)}/simulate`, {
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(reason === undefined ? { event } : { event, reason }),
  });
