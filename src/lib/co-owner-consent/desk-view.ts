// 審核台共有人同意書核對頁的畫面規則（MIL-227 畫面段甲）。純函式加注入的 fetcher，沒有 React，client 與 server 都能匯入。
// 規則的來源是 review.ts（與資料庫一致的原因碼、訊息與表單驗證）。這裡只做畫面需要的整理：
// 狀態、核對項、表單到 body 的轉換、API 回應到固定訊息的對照。
// 錯誤訊息一律用固定文字。範圍備註的內容不放進任何錯誤訊息，也不放進網址（備註可能被誤填個資）。

import type { DeskNextStep } from '../practice-entities/desk-next-step';
import type { CoOwnerConsentKind, CoOwnerConsentStatus } from '../types';
import {
  CHECK_FAILED_MESSAGES,
  END_REASON_LABELS,
  RECHECK_MESSAGES,
  REJECT_REASON_LABELS,
  SCOPE_NOTE_MAX,
  isEndReason,
  isRejectReason,
  validateDecisionForm,
  validateEndForm,
  type EndReason,
  type RejectReason,
} from './review';

export const KIND_LABELS: Record<CoOwnerConsentKind, string> = {
  consent_letter: '共有人同意書',
  management_agreement: '管理約定',
};

/** 核對頁的狀態：通過後失效是「已失效」，其餘依判定結果。 */
export function consentStatusOf(preview: { resolution: 'withdrawn' | 'verified' | 'rejected' | null; ended: boolean }): CoOwnerConsentStatus {
  if (preview.resolution === 'verified') return preview.ended ? 'ended' : 'verified';
  if (preview.resolution === 'rejected') return 'rejected';
  if (preview.resolution === 'withdrawn') return 'withdrawn';
  return 'pending_review';
}

/** 核對頁的「下一步」：做什麼、由誰處理、說明。 */
type ConsentStep = Omit<DeskNextStep, 'tone'>;

const STEPS: Record<CoOwnerConsentStatus, ConsentStep> = {
  pending_review: { headline: '核對同意書原檔並判定', owner: '平台營運者', detail: '開啟原檔，對照下方涵蓋的共有人，逐項確認後通過或退回。' },
  verified: { headline: '已通過核對，不需要處理', owner: '平台營運者', detail: '共有人通知撤回同意時，在下方記錄。' },
  rejected: { headline: '已退回，等待屋主重新上傳', owner: '屋主', detail: '退回的同意書不計入門檻。' },
  ended: { headline: '已記錄撤回同意，不需要處理', owner: '平台營運者', detail: '這份同意書不再計入門檻。' },
  withdrawn: { headline: '屋主已撤下，不需要處理', owner: '屋主', detail: '撤下的同意書不計入門檻，原檔不能開啟。' },
};

export interface ConsentReviewView {
  status: CoOwnerConsentStatus;
  step: ConsentStep;
  /** 顯示哪一張表單：待核對是判定，已通過是記錄撤回同意，其餘沒有。 */
  form: 'review' | 'end' | null;
  /** 待核對時重驗的問題碼。有值時只能退回，不能通過。不是待核對時一律是 null。 */
  problem: string | null;
  /** 同意書綁的是委託申請（申請加租賃單位），不是合約。 */
  forRequest: boolean;
}

/** 核對頁依同意書的狀態決定下一步、表單與綁的目標。送出後的檢查在伺服端，這裡只決定畫面。 */
export function consentReviewView(preview: {
  resolution: 'withdrawn' | 'verified' | 'rejected' | null;
  ended: boolean;
  problem: string | null;
  contractId: string | null;
  requestId: string | null;
}): ConsentReviewView {
  const status = consentStatusOf(preview);
  const pending = status === 'pending_review';
  return {
    status,
    step: STEPS[status],
    form: pending ? 'review' : status === 'verified' ? 'end' : null,
    problem: pending ? preview.problem : null,
    forRequest: preview.contractId === null && preview.requestId !== null,
  };
}

/**
 * 已結案的同意書在核對頁顯示的原因。退回顯示退回原因，失效顯示失效原因，其餘狀態沒有。
 * 原因碼不在固定清單內（或沒有碼）時回 null，不顯示碼本身。
 */
export function closedReasonText(
  status: CoOwnerConsentStatus,
  codes: { rejectReason: string | null; endedReason: string | null },
): { label: string; text: string } | null {
  if (status === 'rejected' && isRejectReason(codes.rejectReason)) return { label: '退回原因', text: REJECT_REASON_LABELS[codes.rejectReason] };
  if (status === 'ended' && isEndReason(codes.endedReason)) return { label: '失效原因', text: END_REASON_LABELS[codes.endedReason] };
  return null;
}

/** 核對項。key 對應 API 的核對欄位（snake_case）。 */
export type CheckKey = 'is_template' | 'sign_lease' | 'sign_pii' | 'no_id_number' | 'grants_lease';
export interface CheckItem {
  key: CheckKey;
  label: string;
}

const NO_ID_NUMBER: CheckItem = { key: 'no_id_number', label: '不含身分證字號與身分證影本' };

/**
 * 通過前必須逐項確認的核對項，依同意書的種類不同。每一項都必須勾選才能通過。
 * sign_lease：法定代理關係（#483）完成之前，系統沒有核對過的代理關係，所以未成年人、受監護或輔助宣告的人，
 * 以及法定代理人或輔助人代簽一律不通過（#484 的驗收條件）。法人由代表人簽名不屬於代簽。
 */
export function checkItems(kind: CoOwnerConsentKind): CheckItem[] {
  if (kind === 'management_agreement') {
    return [{ key: 'grants_lease', label: '明文授權簽約人出租這個租賃單位' }, NO_ID_NUMBER];
  }
  return [
    { key: 'is_template', label: '是平台提供的同意書範本' },
    { key: 'sign_lease', label: '有共有人本人同意出租的簽名（未成年人、受監護宣告人、受輔助宣告人，以及法定代理人或輔助人代簽，一律不勾；法人由代表人簽名不在此限）' },
    { key: 'sign_pii', label: '有共有人同意平台處理個人資料的簽名' },
    NO_ID_NUMBER,
  ];
}

/** 重驗不過時的說明。problem 是資料庫回的重驗問題碼。 */
export const recheckText = (problem: string): string => RECHECK_MESSAGES[problem] ?? '重新核對沒有通過';

/** 範圍備註與期間欄的提示。期間只與今天比，不與合約租期比（主控定案），租期較長時請營運者記在範圍備註。 */
export const PERIOD_HINT = '文件上寫了期間才填，沒寫就留空。文件期間若短於租期，請記在範圍備註';
export const SCOPE_NOTE_HINT = `文件寫了更長的範圍或期間時，照文件記錄。不得含身分證字號，最多 ${SCOPE_NOTE_MAX} 字`;

// ---------------------------------------------------------------------------
// 表單。欄位名稱用 camelCase，API body 用 snake_case。

export interface ReviewFormValues {
  verdict?: 'verify' | 'reject';
  /** 已勾選的核對項。 */
  checks?: CheckKey[];
  templateVersion?: string;
  periodStart?: string;
  periodEnd?: string;
  scopeNote?: string;
  rejectReason?: string;
}

export type ReviewFormField = 'verdict' | 'checks' | 'templateVersion' | 'periodStart' | 'periodEnd' | 'scopeNote' | 'rejectReason';
export type EndFormField = 'endReason' | 'requestedOn';
export type FormError<F extends string> = { field: F; message: string };

const FIELD_OF_API: Record<string, ReviewFormField | EndFormField> = {
  verdict: 'verdict',
  reject_reason: 'rejectReason',
  is_template: 'checks',
  sign_lease: 'checks',
  sign_pii: 'checks',
  no_id_number: 'checks',
  grants_lease: 'checks',
  template_version: 'templateVersion',
  period_start: 'periodStart',
  period_end: 'periodEnd',
  scope_note: 'scopeNote',
  reason: 'endReason',
  requested_on: 'requestedOn',
};

/** 欄位預設的固定訊息。伺服端的訊息含技術欄位名稱時用這裡的文字。 */
const FIELD_FALLBACK: Record<ReviewFormField | EndFormField, string> = {
  verdict: '請選擇通過或退回',
  checks: '核對項沒有填寫完整',
  templateVersion: '請選擇文件上印的範本版本',
  periodStart: '開始日不正確',
  periodEnd: '結束日不正確',
  scopeNote: '範圍備註不正確',
  rejectReason: '請選擇退回原因',
  endReason: '請選擇撤回的原因',
  requestedOn: '請填當事人通知平台的日期',
};

/** 中文訊息而且沒有英文欄位名稱，才直接給營運者看。 */
const READABLE = (text: string): boolean => /[一-鿿]/.test(text) && !/[A-Za-z]/.test(text);

/** API 的欄位錯誤對到畫面欄位。訊息已經是中文就照用，否則用欄位的固定訊息。 */
export function fieldErrorFromApi(field: string | undefined, message: string | undefined): FormError<ReviewFormField | EndFormField> | null {
  const mapped = field ? FIELD_OF_API[field] : undefined;
  if (!mapped) return null;
  return { field: mapped, message: message && READABLE(message) ? message : FIELD_FALLBACK[mapped] };
}

/** 退回的 body：只有原因碼。 */
export function buildRejectBody(reason: RejectReason): Record<string, unknown> {
  return { verdict: 'reject', reject_reason: reason };
}

/** 通過的 body。只送這個種類有的核對項，其他欄位不送。空白的期間與備註不送。 */
export function buildVerifyBody(kind: CoOwnerConsentKind, values: ReviewFormValues): Record<string, unknown> {
  const checked = new Set(values.checks ?? []);
  const body: Record<string, unknown> = { verdict: 'verify' };
  for (const item of checkItems(kind)) body[item.key] = checked.has(item.key);
  if (kind === 'consent_letter' && values.templateVersion) body.template_version = values.templateVersion;
  if (values.periodStart) body.period_start = values.periodStart;
  if (values.periodEnd) body.period_end = values.periodEnd;
  const note = values.scopeNote?.trim();
  if (note) body.scope_note = note;
  return body;
}

/**
 * 送出前的檢查，順序與畫面上欄位的順序相同，回第一個錯誤。
 * 格式的規則（日期、備註長度與身分證字號格式）用伺服端同一個函式，畫面不放寬也不另寫一份。
 */
export function validateReviewForm(kind: CoOwnerConsentKind, values: ReviewFormValues): { ok: true; body: Record<string, unknown> } | { ok: false; error: FormError<ReviewFormField> } {
  if (values.verdict !== 'verify' && values.verdict !== 'reject') return { ok: false, error: { field: 'verdict', message: FIELD_FALLBACK.verdict } };
  if (values.verdict === 'reject') {
    if (!isRejectReason(values.rejectReason)) return { ok: false, error: { field: 'rejectReason', message: FIELD_FALLBACK.rejectReason } };
    return { ok: true, body: buildRejectBody(values.rejectReason) };
  }
  const checked = new Set(values.checks ?? []);
  const missing = checkItems(kind).filter((item) => !checked.has(item.key));
  if (missing.length > 0) {
    return { ok: false, error: { field: 'checks', message: `還有 ${missing.length} 項沒有確認。每一項都符合才能通過，不符合時請改選退回` } };
  }
  if (kind === 'consent_letter' && !values.templateVersion) return { ok: false, error: { field: 'templateVersion', message: FIELD_FALLBACK.templateVersion } };
  const body = buildVerifyBody(kind, values);
  const form = validateDecisionForm(body);
  if (!form.ok) {
    const mapped = fieldErrorFromApi(form.error.field, form.error.message);
    return { ok: false, error: (mapped as FormError<ReviewFormField> | null) ?? { field: 'checks', message: FIELD_FALLBACK.checks } };
  }
  return { ok: true, body };
}

/** 撤回同意的表單檢查。請求日期不得晚於今天（臺北時間）。 */
export function validateEndFormValues(values: { endReason?: string; requestedOn?: string }, today: string): { ok: true; body: { reason: EndReason; requested_on: string } } | { ok: false; error: FormError<EndFormField> } {
  if (!isEndReason(values.endReason)) return { ok: false, error: { field: 'endReason', message: FIELD_FALLBACK.endReason } };
  if (!values.requestedOn) return { ok: false, error: { field: 'requestedOn', message: FIELD_FALLBACK.requestedOn } };
  const body = { reason: values.endReason, requested_on: values.requestedOn };
  const form = validateEndForm(body, today);
  if (!form.ok) {
    const message = form.error.field === 'requested_on' && values.requestedOn > today ? '請求日期不得晚於今天' : FIELD_FALLBACK.requestedOn;
    return { ok: false, error: { field: 'requestedOn', message } };
  }
  return { ok: true, body };
}

// ---------------------------------------------------------------------------
// API 呼叫。判定與撤回共用的失敗分類。

const GENERIC_ERROR = '送出失敗，請稍後再試一次。仍然失敗時請回報給工程團隊';

export type DeskFailure =
  /** 欄位錯誤：焦點移到那個欄位。 */
  | { kind: 'field'; field: ReviewFormField | EndFormField; message: string }
  /** 通過的條件沒滿足或重驗不過：顯示在表單上，什麼都沒寫入。 */
  | { kind: 'checks_failed'; message: string }
  | { kind: 'recheck_failed'; message: string }
  /** 項目的狀態已經變了（已判定、已記錄、不是已通過）：重新載入畫面。 */
  | { kind: 'stale'; message: string }
  /** 沒有權限、找不到項目、網路或伺服器錯誤。 */
  | { kind: 'error'; message: string };

interface ApiBody {
  error?: string;
  field?: string;
  code?: string;
  detail?: string;
  problem?: string;
  data?: { outcome?: string; after_signing?: boolean };
}

async function readBody(response: Response): Promise<ApiBody> {
  try {
    return (await response.json()) as ApiBody;
  } catch {
    return {};
  }
}

/** 400、401、403、404 與其他錯誤共用的分類。 */
function commonFailure(status: number, body: ApiBody): DeskFailure {
  if (status === 400) {
    const field = fieldErrorFromApi(body.field, body.error);
    if (field) return { kind: 'field', ...field };
  }
  if (status === 401) return { kind: 'error', message: '登入已過期，請重新登入後再送出' };
  if (status === 403) return { kind: 'error', message: '只有平台營運者身分能執行這個動作' };
  if (status === 404) return { kind: 'error', message: '審核項目不存在，請回審核台重新選擇' };
  return { kind: 'error', message: GENERIC_ERROR };
}

export type DecisionCallResult = { kind: 'ok'; outcome: 'verified' | 'rejected' } | { kind: 'failure'; failure: DeskFailure };

export const DECISION_DONE_TEXT: Record<'verified' | 'rejected', string> = {
  verified: '已通過核對。這份同意書開始計入共有人同意的門檻',
  rejected: '已退回。這份同意書不計入門檻，屋主能重新上傳',
};

/** 送出通過或退回。 */
export async function postDecision(fetcher: typeof fetch, itemId: string, body: Record<string, unknown>): Promise<DecisionCallResult> {
  let response: Response;
  try {
    response = await fetcher(`/api/desk/co-owner-consents/${itemId}/decision`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    return { kind: 'failure', failure: { kind: 'error', message: '網路連線失敗，請檢查連線後再送出' } };
  }
  const json = await readBody(response);
  if (response.ok && (json.data?.outcome === 'verified' || json.data?.outcome === 'rejected')) return { kind: 'ok', outcome: json.data.outcome };
  if (response.status === 409) return { kind: 'failure', failure: { kind: 'stale', message: '這份同意書已經判定過，畫面已更新' } };
  if (response.status === 422 && json.code === 'checks_failed') {
    return { kind: 'failure', failure: { kind: 'checks_failed', message: CHECK_FAILED_MESSAGES[json.detail ?? ''] ?? '通過的條件沒有滿足，請改選退回' } };
  }
  if (response.status === 422 && json.code === 'recheck_failed') {
    return { kind: 'failure', failure: { kind: 'recheck_failed', message: RECHECK_MESSAGES[json.problem ?? ''] ?? '重新核對沒有通過，請改選退回' } };
  }
  return { kind: 'failure', failure: commonFailure(response.status, json) };
}

export type EndCallResult = { kind: 'ok'; afterSigning: boolean } | { kind: 'failure'; failure: DeskFailure };

/** 記錄撤回同意成功後的說明。簽約後撤回時，已簽的合約不受影響，只記錄。 */
export function endDoneText(afterSigning: boolean): string {
  return afterSigning
    ? '已記錄撤回同意。合約已經簽署，已簽的合約不受影響，這裡只記錄。續約必須重新取得同意書'
    : '已記錄撤回同意。這份同意書不再計入共有人同意的門檻';
}

/** 送出記錄撤回同意。 */
export async function postEnd(fetcher: typeof fetch, itemId: string, body: { reason: EndReason; requested_on: string }): Promise<EndCallResult> {
  let response: Response;
  try {
    response = await fetcher(`/api/desk/co-owner-consents/${itemId}/end`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    return { kind: 'failure', failure: { kind: 'error', message: '網路連線失敗，請檢查連線後再送出' } };
  }
  const json = await readBody(response);
  if (response.ok && json.data?.outcome === 'ended') return { kind: 'ok', afterSigning: json.data.after_signing === true };
  if (response.status === 409 && json.code === 'already_ended') return { kind: 'failure', failure: { kind: 'stale', message: '這份同意書已經記錄過撤回，畫面已更新' } };
  if (response.status === 409) return { kind: 'failure', failure: { kind: 'stale', message: '只有已通過核對的同意書能記錄撤回，畫面已更新' } };
  return { kind: 'failure', failure: commonFailure(response.status, json) };
}
