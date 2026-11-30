// 修正建號的呼叫流程（MIL-219 畫面段）。純函式加注入的 fetcher，沒有 React，沒有全域狀態。
// 兩條路：營運者的核准與駁回（POST /api/desk/ownership/[id]/rekey-decision），
// 申請人的補傳謄本（POST /api/properties/[id]/anchor-key/transcript）與個資告知（POST .../ownership/consent）。
// 錯誤依 API 的回應分類，畫面依類別決定錯誤顯示在哪裡。不猜 API 沒有回的情況：沒有對應類別的回應，顯示 API 給的文字。
import {
  REKEY_ALREADY_RESOLVED_MESSAGE,
  REKEY_FORBIDDEN_MESSAGE,
  REKEY_NETWORK_MESSAGE,
  REKEY_NOT_FOUND_MESSAGE,
  REKEY_OUTCOME_MESSAGES,
} from './rekey-display';
import { isNoticeStale } from '../labels/consent-notice-labels';

const postJson = (fetcher: typeof fetch, url: string, body: unknown) =>
  fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const readJson = async (res: Response): Promise<Record<string, unknown>> => {
  const json: unknown = await res.json().catch(() => ({}));
  return json && typeof json === 'object' ? (json as Record<string, unknown>) : {};
};

const text = (value: unknown): string | undefined => (typeof value === 'string' && value !== '' ? value : undefined);

// ---------------------------------------------------------------------------
// 營運者的決定

export type RekeyDecisionBody = { verdict: 'approve'; key_match: true; holder_match: true } | { verdict: 'reject'; reason: string };

export type RekeyOutcome = 'approved' | 'rejected' | 'unchanged';

/** 決定失敗的分類。畫面依 kind 決定錯誤顯示的位置與要不要重新讀取。 */
export type RekeyDecisionFailure =
  /** 核准被擋下，項目不動，只能駁回。message 是 API 給營運者的說明。需要重新讀取。 */
  | { kind: 'blocked'; message: string }
  /** 兩項比對有一項不是 true。field 指出哪一項。 */
  | { kind: 'checks_failed'; field: 'key_match' | 'holder_match'; message: string }
  /** 已決定過。需要重新讀取。 */
  | { kind: 'already_resolved'; message: string }
  /** 欄位有誤，field 指出哪一欄。 */
  | { kind: 'field'; field: 'reason' | 'key_match' | 'holder_match' | 'verdict'; message: string }
  | { kind: 'forbidden'; message: string }
  | { kind: 'not_found'; message: string }
  | { kind: 'other'; message: string };

export type RekeyDecisionResult = { kind: 'done'; outcome: RekeyOutcome; message: string } | { kind: 'failure'; failure: RekeyDecisionFailure };

const OUTCOMES: readonly RekeyOutcome[] = ['approved', 'rejected', 'unchanged'];
const FIELDS = ['reason', 'key_match', 'holder_match', 'verdict'] as const;

/** HTTP 錯誤轉成分類。 */
export function classifyRekeyFailure(status: number, json: Record<string, unknown>): RekeyDecisionFailure {
  const error = text(json.error);
  if (status === 409) {
    if (json.code === 'blocked') return { kind: 'blocked', message: error ?? '現在不能核准，只能駁回' };
    if (json.code === 'checks_failed') {
      const field = json.field === 'holder_match' ? 'holder_match' : 'key_match';
      return { kind: 'checks_failed', field, message: error ?? '兩項比對都必須相符才能核准，不符時請駁回' };
    }
    if (json.code === 'already_resolved') return { kind: 'already_resolved', message: REKEY_ALREADY_RESOLVED_MESSAGE };
    return { kind: 'other', message: `${error ?? '這個項目現在不能決定'}。請重新整理畫面後再試。` };
  }
  if (status === 400) {
    const field = FIELDS.find((f) => f === json.field);
    if (field) return { kind: 'field', field, message: error ?? '欄位有誤，請修正後再送出' };
  }
  if (status === 401 || status === 403) return { kind: 'forbidden', message: REKEY_FORBIDDEN_MESSAGE };
  if (status === 404) return { kind: 'not_found', message: REKEY_NOT_FOUND_MESSAGE };
  return { kind: 'other', message: `${error ?? '決定失敗'}。請稍後再送出一次。` };
}

export const rekeyDecisionUrl = (itemId: string) => `/api/desk/ownership/${encodeURIComponent(itemId)}/rekey-decision`;

/** 送出核准或駁回。 */
export async function sendRekeyDecision(fetcher: typeof fetch, itemId: string, body: RekeyDecisionBody): Promise<RekeyDecisionResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, rekeyDecisionUrl(itemId), body);
  } catch {
    return { kind: 'failure', failure: { kind: 'other', message: REKEY_NETWORK_MESSAGE } };
  }
  const json = await readJson(res);
  if (!res.ok) return { kind: 'failure', failure: classifyRekeyFailure(res.status, json) };
  const data = json.data as { outcome?: unknown } | undefined;
  const outcome = OUTCOMES.find((o) => o === data?.outcome);
  if (!outcome) {
    return { kind: 'failure', failure: { kind: 'already_resolved', message: '決定的結果無法辨識。畫面已更新為最新狀態，請確認結果。' } };
  }
  return { kind: 'done', outcome, message: REKEY_OUTCOME_MESSAGES[outcome] };
}

// ---------------------------------------------------------------------------
// 申請人補傳新謄本

/** 補傳失敗的分類。409 有三個 code，403 是還沒同意個資告知。 */
export type RekeyTranscriptFailure =
  | { kind: 'consent_required'; message: string }
  | { kind: 'no_open_request'; message: string }
  | { kind: 'not_verified'; message: string }
  | { kind: 'archived'; message: string }
  | { kind: 'file'; message: string }
  | { kind: 'other'; message: string };

export type RekeyTranscriptResult = { kind: 'attached' } | { kind: 'failure'; failure: RekeyTranscriptFailure };

export const rekeyTranscriptUrl = (propertyId: string) => `/api/properties/${encodeURIComponent(propertyId)}/anchor-key/transcript`;

export function classifyTranscriptFailure(status: number, json: Record<string, unknown>): RekeyTranscriptFailure {
  const error = text(json.error);
  if (status === 403 && json.code === 'consent_required') return { kind: 'consent_required', message: error ?? '請先閱讀並同意個資告知' };
  if (status === 409) {
    if (json.code === 'no_open_request') return { kind: 'no_open_request', message: error ?? '這個物件沒有等待審核的修正建號' };
    if (json.code === 'not_verified') return { kind: 'not_verified', message: error ?? '物件目前不能修正建號' };
    if (json.code === 'archived') return { kind: 'archived', message: error ?? '物件已封存，不能補傳謄本' };
  }
  if (status === 400) return { kind: 'file', message: error ?? '檔案不合格，請換一個檔案' };
  return { kind: 'other', message: `${error ?? '補傳失敗'}。請稍後再補傳一次。` };
}

/** 補傳新謄本。multipart，欄位 file。 */
export async function sendRekeyTranscript(fetcher: typeof fetch, propertyId: string, file: File | Blob): Promise<RekeyTranscriptResult> {
  const body = new FormData();
  body.set('file', file);
  let res: Response;
  try {
    res = await fetcher(rekeyTranscriptUrl(propertyId), { method: 'POST', body });
  } catch {
    return { kind: 'failure', failure: { kind: 'other', message: REKEY_NETWORK_MESSAGE } };
  }
  if (res.ok) return { kind: 'attached' };
  return { kind: 'failure', failure: classifyTranscriptFailure(res.status, await readJson(res)) };
}

/** stale：畫面顯示的告知版本已不是現行版（MIL-262）。同意沒有記錄，畫面要重新載入告知。 */
export type RekeyConsentResult = { kind: 'recorded'; agreed: boolean } | { kind: 'stale' } | { kind: 'failure'; message: string };

export const consentUrl = (propertyId: string) => `/api/properties/${encodeURIComponent(propertyId)}/ownership/consent`;

/** 記錄個資告知的同意或反對。補傳謄本前必須先同意。version 是畫面顯示的那份告知的版本（MIL-262）。 */
export async function sendConsent(fetcher: typeof fetch, propertyId: string, decision: 'agree' | 'object', version: number): Promise<RekeyConsentResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, consentUrl(propertyId), { decision, version });
  } catch {
    return { kind: 'failure', message: REKEY_NETWORK_MESSAGE };
  }
  const json = await readJson(res);
  if (isNoticeStale(res.status, json)) return { kind: 'stale' };
  if (!res.ok) return { kind: 'failure', message: `${text(json.error) ?? '記錄失敗'}。請稍後再按一次。` };
  const data = json.data as { consent?: { agreed?: unknown } } | undefined;
  return { kind: 'recorded', agreed: data?.consent?.agreed === true };
}
