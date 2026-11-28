// 審核台個案畫面呼叫 API 的流程（MIL-225 畫面段二）。純函式加注入的 fetcher，沒有 React，沒有全域狀態。
//
// - 預覽：POST /api/desk/ownership/[id]/conflict-preview，回 snake_case，這裡轉成 OwnershipConflictDecisionPreview。
// - 決定：POST /api/desk/ownership/[id]/conflict-decision。409 的 code 對到固定說明，表單不清空。
// - 聯絡：POST /api/desk/ownership/[id]/contacts。
// 錯誤文字只用這裡與 messages.ts 的固定文字，不顯示 route 回的 error（它可能含給 API 呼叫端看的說法）。
import type { OwnershipConflictDecision, OwnershipConflictDecisionPreview } from '../types';
import type { ConflictDecisionField, ContactFormField } from './conflict-forms';
import {
  CONFLICT_ALREADY_DECIDED_MESSAGE,
  CONFLICT_BLOCK_EXPLANATIONS,
  type ConflictBlockExplanationCode,
} from './messages';

export const CONFLICT_NETWORK_ERROR_MESSAGE = '網路發生問題。請檢查連線後再送出一次。';
const FORBIDDEN_MESSAGE = '只有平台營運者身分能處理個案。請從右上角切換身分後再試。';
const NOT_FOUND_MESSAGE = '找不到這個個案。請回審核台確認項目還在。';
const PREVIEW_UNREADABLE_MESSAGE = '預覽的結果無法辨識。請重新選擇決定。';

const BLOCK_CODES = ['draft_older_than_roster', 'coexist_roster_mismatch', 'conflict_needs_reopen'] as const;
type BlockCode = (typeof BLOCK_CODES)[number];
const isBlockCode = (value: unknown): value is BlockCode => BLOCK_CODES.some((c) => c === value);
const isExplanationCode = (value: unknown): value is ConflictBlockExplanationCode =>
  typeof value === 'string' && Object.prototype.hasOwnProperty.call(CONFLICT_BLOCK_EXPLANATIONS, value);

/** 錯誤碼對應的說明。 */
export function blockExplanation(code: ConflictBlockExplanationCode): string {
  return CONFLICT_BLOCK_EXPLANATIONS[code];
}

const base = (itemId: string) => `/api/desk/ownership/${encodeURIComponent(itemId)}`;

const postJson = (fetcher: typeof fetch, url: string, body: unknown) =>
  fetcher(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });

const readJson = async (res: Response): Promise<Record<string, unknown>> => {
  const json: unknown = await res.json().catch(() => ({}));
  return typeof json === 'object' && json !== null ? (json as Record<string, unknown>) : {};
};

const count = (value: unknown): number => (typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : 0);

const DECISIONS: readonly OwnershipConflictDecision[] = ['later_prevails', 'later_rejected', 'coexist'];

/** 讀預覽的 200 回應。decision 或 status 無法辨識時回 null。 */
export function parseConflictPreview(json: unknown): OwnershipConflictDecisionPreview | null {
  const data = (json as { data?: unknown } | null | undefined)?.data;
  if (typeof data !== 'object' || data === null) return null;
  const r = data as Record<string, unknown>;
  const decision = DECISIONS.find((d) => d === r.decision);
  if (!decision || (r.status !== 'open' && r.status !== 'decided') || typeof r.allowed !== 'boolean') return null;
  return {
    decision,
    status: r.status,
    allowed: r.allowed,
    blockCode: isBlockCode(r.block_code) ? r.block_code : null,
    branch: typeof r.branch === 'string' ? r.branch : null,
    needsConfirmation: r.needs_confirmation === true,
    lapsingOrgCount: count(r.lapsing_org_count),
    activeCaseCount: count(r.active_case_count),
  };
}

/** 預覽說「不能做」時顯示的說明。不能做卻沒有錯誤碼時，用最保守的說法。 */
export function previewBlockText(preview: OwnershipConflictDecisionPreview): string | null {
  if (preview.status === 'decided') return CONFLICT_ALREADY_DECIDED_MESSAGE;
  if (preview.allowed) return null;
  return preview.blockCode ? blockExplanation(preview.blockCode) : blockExplanation('conflict_needs_reopen');
}

export type ConflictPreviewResult = { kind: 'ok'; preview: OwnershipConflictDecisionPreview } | { kind: 'failure'; message: string };

export async function fetchConflictPreview(fetcher: typeof fetch, itemId: string, decision: OwnershipConflictDecision): Promise<ConflictPreviewResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, `${base(itemId)}/conflict-preview`, { decision });
  } catch {
    return { kind: 'failure', message: CONFLICT_NETWORK_ERROR_MESSAGE };
  }
  const json = await readJson(res);
  if (!res.ok) return { kind: 'failure', message: failureMessage(res.status, json, '預覽失敗') };
  const preview = parseConflictPreview(json);
  return preview ? { kind: 'ok', preview } : { kind: 'failure', message: PREVIEW_UNREADABLE_MESSAGE };
}

function failureMessage(status: number, json: Record<string, unknown>, fallback: string): string {
  if (status === 401 || status === 403) return FORBIDDEN_MESSAGE;
  if (status === 404) return NOT_FOUND_MESSAGE;
  return `${typeof json.error === 'string' && json.error !== '' ? json.error : fallback}。請稍後再送出一次。`;
}

/** 決定失敗的分類。畫面依 kind 決定錯誤顯示在哪裡。 */
export type ConflictDecisionFailure =
  /** 409 且有錯誤碼：不能做或沒帶確認。畫面顯示說明並停用送出，表單不清空。 */
  | { kind: 'blocked'; code: ConflictBlockExplanationCode; message: string }
  /** 409 沒有錯誤碼：個案已決定，或資料庫拒絕。畫面更新成最新狀態。 */
  | { kind: 'resolved'; message: string }
  | { kind: 'field'; field: ConflictDecisionField; message: string }
  | { kind: 'other'; message: string };

const DECISION_FIELDS: readonly ConflictDecisionField[] = ['decision', 'reason', 'basis'];

export function classifyDecisionFailure(status: number, json: Record<string, unknown>): ConflictDecisionFailure {
  if (status === 409) {
    if (isExplanationCode(json.code)) return { kind: 'blocked', code: json.code, message: blockExplanation(json.code) };
    const text = typeof json.error === 'string' && json.error !== '' ? json.error : null;
    // 沒有錯誤碼的 409：已決定過，或資料庫拒絕（個案或節點的狀態已變）。顯示伺服器的原因，並說明畫面會更新
    return { kind: 'resolved', message: text && text !== '這個衝突已經決定過' ? `${text}。畫面已更新為最新狀態。` : CONFLICT_ALREADY_DECIDED_MESSAGE };
  }
  const field = DECISION_FIELDS.find((f) => f === json.field);
  if (status === 400 && field) return { kind: 'field', field, message: typeof json.error === 'string' ? json.error : '欄位有誤，請修正後再送出' };
  return { kind: 'other', message: failureMessage(status, json, '決定失敗') };
}

export type ConflictDecisionResult =
  | { kind: 'decided'; decision: OwnershipConflictDecision; affectedCaseCount: number; lapsedCount: number }
  | { kind: 'failure'; failure: ConflictDecisionFailure };

export async function sendConflictDecision(fetcher: typeof fetch, itemId: string, body: Record<string, unknown>): Promise<ConflictDecisionResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, `${base(itemId)}/conflict-decision`, body);
  } catch {
    return { kind: 'failure', failure: { kind: 'other', message: CONFLICT_NETWORK_ERROR_MESSAGE } };
  }
  const json = await readJson(res);
  if (!res.ok) return { kind: 'failure', failure: classifyDecisionFailure(res.status, json) };
  const data = (json.data ?? {}) as Record<string, unknown>;
  const decision = DECISIONS.find((d) => d === data.decision);
  if (!decision) return { kind: 'failure', failure: { kind: 'resolved', message: '決定的結果無法辨識。畫面已更新為最新狀態，請確認決定。' } };
  return { kind: 'decided', decision, affectedCaseCount: count(data.affected_case_count), lapsedCount: count(data.lapsed_count) };
}

/** 決定成功後給營運者看的一句話。數字只有後來的成立有值。 */
export function decidedReport(result: { decision: OwnershipConflictDecision; affectedCaseCount: number; lapsedCount: number }): string {
  if (result.decision === 'later_prevails') {
    return `已記下決定，項目回到已處理的狀態。失效的節點有 ${result.lapsedCount} 個，進行中的案件有 ${result.affectedCaseCount} 個。`;
  }
  return '已記下決定，項目回到已處理的狀態。';
}

export type ContactFailure = { kind: 'field'; field: ContactFormField; message: string } | { kind: 'other'; message: string };
export type ContactResult = { kind: 'recorded' } | { kind: 'failure'; failure: ContactFailure };

const CONTACT_FIELDS: readonly ContactFormField[] = ['target', 'channel', 'outcome', 'contactedAt'];

export async function sendContact(fetcher: typeof fetch, itemId: string, body: Record<string, unknown>): Promise<ContactResult> {
  let res: Response;
  try {
    res = await postJson(fetcher, `${base(itemId)}/contacts`, body);
  } catch {
    return { kind: 'failure', failure: { kind: 'other', message: CONFLICT_NETWORK_ERROR_MESSAGE } };
  }
  if (res.ok) return { kind: 'recorded' };
  const json = await readJson(res);
  const field = CONTACT_FIELDS.find((f) => f === json.field);
  if (res.status === 400 && field) return { kind: 'failure', failure: { kind: 'field', field, message: typeof json.error === 'string' ? json.error : '欄位有誤，請修正後再送出' } };
  return { kind: 'failure', failure: { kind: 'other', message: failureMessage(res.status, json, '記錄失敗') } };
}
