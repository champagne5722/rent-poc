// 審核台個案畫面的表單狀態與驗證（MIL-225 畫面段二）。純函式，沒有 I/O，沒有 React。
//
// 決定表單：先選三種決定之一，畫面立刻打預覽。預覽回不能做時顯示說明並停用送出。
// 欄位規則與 API 同一組（conflict-forms.ts 的 validateConflictDecisionForm、validateContactForm），這裡多做的事是把錯誤對到欄位。
import type { OwnershipConflictBasis, OwnershipConflictContactChannel, OwnershipConflictContactTarget, OwnershipConflictDecision, OwnershipConflictDecisionPreview } from '../types';
import { CONFLICT_REASON_MAX, CONTACT_OUTCOME_MAX, validateConflictDecisionForm, validateContactForm, type ConflictDecisionField, type ContactFormField } from './conflict-forms';

export { CONFLICT_REASON_MAX, CONTACT_OUTCOME_MAX };

// ---------------------------------------------------------------------------
// 決定表單

export interface ConflictDecisionFormState {
  decision: OwnershipConflictDecision | null;
  reason: string;
  basis: OwnershipConflictBasis | null;
}

export const initialConflictDecisionForm: ConflictDecisionFormState = { decision: null, reason: '', basis: null };

/** 換決定時，不符的項目只有後來的不成立需要，其他決定清掉。理由保留。 */
export function selectDecision(state: ConflictDecisionFormState, decision: OwnershipConflictDecision): ConflictDecisionFormState {
  return { ...state, decision, basis: decision === 'later_rejected' ? state.basis : null };
}

export type ConflictDecisionErrors = Partial<Record<ConflictDecisionField, string>>;

/**
 * 驗證決定表單。每個欄位各一則錯誤，畫面把焦點移到畫面順序上第一個。
 * 規則用 validateConflictDecisionForm（與 API 同一個函式）。它一次只回一個欄位的錯誤，
 * 所以每次只讓一個欄位保留實際的值，其他欄位換成合格的值，才能一次列出全部的錯誤。
 */
export function validateConflictForm(state: ConflictDecisionFormState): ConflictDecisionErrors {
  const errors: ConflictDecisionErrors = {};
  const decision = state.decision;
  if (decision === null) {
    errors.decision = '請選擇三種決定之一';
  }
  const okBasis = decision === 'later_rejected' ? 'key_mismatch' : null;
  const only = (field: ConflictDecisionField, input: { decision: unknown; reason: unknown; basis: unknown }) => {
    const result = validateConflictDecisionForm(input);
    if (!result.ok && result.field === field) errors[field] = result.message;
  };
  if (decision !== null) {
    only('reason', { decision, reason: state.reason, basis: okBasis });
    only('basis', { decision, reason: 'x', basis: state.basis });
  } else {
    // 還沒選決定時，理由仍要檢查，營運者才知道還缺哪些
    only('reason', { decision: 'coexist', reason: state.reason, basis: null });
  }
  return errors;
}

/** 畫面順序：決定、不符的項目、理由。 */
export const CONFLICT_FIELD_ORDER: readonly ConflictDecisionField[] = ['decision', 'basis', 'reason'];

export function firstErrorField(errors: ConflictDecisionErrors): ConflictDecisionField | null {
  return CONFLICT_FIELD_ORDER.find((f) => errors[f] !== undefined) ?? null;
}

/** 預覽的狀態。決定換了或預覽失敗時回到對應的值。 */
export type ConflictPreviewState =
  | { kind: 'idle' }
  | { kind: 'loading'; decision: OwnershipConflictDecision }
  | { kind: 'ok'; preview: OwnershipConflictDecisionPreview }
  | { kind: 'error'; message: string };

/** 預覽回不能做、個案已決定，或還在載入時，不能送出。沒選決定時也不能。 */
export function canSubmitDecision(state: ConflictDecisionFormState, preview: ConflictPreviewState, busy: boolean): boolean {
  if (busy || state.decision === null) return false;
  if (preview.kind !== 'ok') return false;
  return preview.preview.decision === state.decision && preview.preview.status === 'open' && preview.preview.allowed;
}

/** 後來的成立要第二道確認。以預覽的 needsConfirmation 為準。 */
export function needsSecondConfirm(preview: OwnershipConflictDecisionPreview): boolean {
  return preview.needsConfirmation;
}

/** 決定的 body。只有帶第二道確認時才有 confirm_ownership_change，且只有後來的成立。 */
export function decisionRequestBody(state: ConflictDecisionFormState, confirmed: boolean): Record<string, unknown> {
  const result = validateConflictDecisionForm({ decision: state.decision, reason: state.reason, basis: state.basis });
  if (!result.ok) throw new Error(`決定表單未通過驗證：${result.field}`);
  const { decision, reason, basis } = result.value;
  return {
    decision,
    reason,
    ...(basis ? { basis } : {}),
    ...(decision === 'later_prevails' && confirmed ? { confirm_ownership_change: true } : {}),
  };
}

// ---------------------------------------------------------------------------
// 聯絡紀錄表單

export interface ContactFormState {
  target: OwnershipConflictContactTarget | null;
  channel: OwnershipConflictContactChannel | null;
  outcome: string;
  /** datetime-local 輸入框的值（YYYY-MM-DDTHH:mm，臺北時間）。空字串表示取現在。 */
  contactedAt: string;
}

export const initialContactForm: ContactFormState = { target: null, channel: null, outcome: '', contactedAt: '' };

export type ContactErrors = Partial<Record<ContactFormField, string>>;

/** datetime-local 的值轉成 ISO。固定當作臺北時間（UTC+8），不依瀏覽器時區。格式不對回原字串，讓驗證擋下。 */
export function contactedAtToIso(value: string): string {
  if (value.trim() === '') return '';
  const match = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(?::(\d{2}))?$/.exec(value);
  if (!match) return value;
  const iso = `${match[1]}T${match[2]}:${match[3] ?? '00'}+08:00`;
  return Number.isNaN(new Date(iso).getTime()) ? value : new Date(iso).toISOString();
}

/** 驗證聯絡表單，每個欄位各一則錯誤。now 由呼叫端傳入，方便測試。 */
export function validateContactState(state: ContactFormState, now: Date): ContactErrors {
  const errors: ContactErrors = {};
  const raw = { target: state.target, channel: state.channel, outcome: state.outcome, contactedAt: contactedAtToIso(state.contactedAt) };
  const check = (patch: Partial<typeof raw>): ReturnType<typeof validateContactForm> => validateContactForm({ ...raw, ...patch }, now);
  // 逐欄位驗證：把其他欄位換成合格的值，只留下要檢查的欄位
  const good = { target: 'earlier', channel: 'phone', outcome: '已聯絡', contactedAt: '' } as const;
  for (const field of ['target', 'channel', 'outcome', 'contactedAt'] as const) {
    const result = check({ ...good, [field]: raw[field] });
    if (!result.ok && result.field === field) errors[field] = result.message;
  }
  return errors;
}

export const CONTACT_FIELD_ORDER: readonly ContactFormField[] = ['target', 'channel', 'outcome', 'contactedAt'];

export function firstContactErrorField(errors: ContactErrors): ContactFormField | null {
  return CONTACT_FIELD_ORDER.find((f) => errors[f] !== undefined) ?? null;
}

/** 聯絡的 body。沒填時間就不帶 contacted_at，由伺服器取現在。 */
export function contactRequestBody(state: ContactFormState): Record<string, unknown> {
  const contactedAt = contactedAtToIso(state.contactedAt);
  return {
    target: state.target,
    channel: state.channel,
    outcome: state.outcome.trim(),
    ...(contactedAt ? { contacted_at: contactedAt } : {}),
  };
}
