// 系統外結算表單的狀態與檢查（MIL-243 畫面段）。純函式，沒有 I/O。
// 畫面只檢查格式與「結算日不能晚於今天」。伺服器用資料庫的台北日期做最後的判斷。

import { SETTLEMENT_NOTE_MAX } from '@/lib/case-settlement/types';
import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES } from '@/lib/file-store/evidence-file';
import { SETTLEMENT_FIELD_ERRORS } from '@/lib/labels/case-settlement-labels';

export interface SettlementForm {
  settledOn: string;
  note: string;
  evidence: File | null;
}

export interface SettlementErrors {
  settledOn?: string;
  note?: string;
  evidence?: string;
}

export const SETTLEMENT_FIELDS = ['settledOn', 'note', 'evidence'] as const;
export type SettlementField = (typeof SETTLEMENT_FIELDS)[number];

const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 台北時間的今天，YYYY-MM-DD。 */
export function todayInTaipei(now: Date = new Date()): string {
  const parts = Object.fromEntries(TAIPEI_DATE.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 結算日預設今天，備註空白，沒有證明檔。 */
export const emptySettlementForm = (today: string): SettlementForm => ({ settledOn: today, note: '', evidence: null });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 證明檔的檢查。類型看瀏覽器回報的值，伺服器另外看檔頭。 */
export function validateEvidence(file: Pick<File, 'type' | 'size'> | null): string | undefined {
  if (!file) return undefined;
  if (!Object.prototype.hasOwnProperty.call(EVIDENCE_TYPES, file.type)) return SETTLEMENT_FIELD_ERRORS.evidenceType;
  if (file.size > EVIDENCE_MAX_BYTES) return SETTLEMENT_FIELD_ERRORS.evidenceSize;
  return undefined;
}

export function validateSettlement(form: SettlementForm, today: string): SettlementErrors {
  const errors: SettlementErrors = {};
  if (form.settledOn === '' || !isCalendarDate(form.settledOn)) errors.settledOn = SETTLEMENT_FIELD_ERRORS.settledOnRequired;
  else if (form.settledOn > today) errors.settledOn = SETTLEMENT_FIELD_ERRORS.settledOnFuture;

  const note = form.note.trim();
  if (note === '') errors.note = SETTLEMENT_FIELD_ERRORS.noteRequired;
  else if ([...note].length > SETTLEMENT_NOTE_MAX) errors.note = SETTLEMENT_FIELD_ERRORS.noteTooLong(SETTLEMENT_NOTE_MAX);

  const evidence = validateEvidence(form.evidence);
  if (evidence) errors.evidence = evidence;
  return errors;
}

export const hasSettlementErrors = (errors: SettlementErrors): boolean => Object.values(errors).some((v) => v !== undefined);

/** 第一個有錯的欄位，依畫面由上到下的順序。 */
export const firstSettlementError = (errors: SettlementErrors): SettlementField | null => SETTLEMENT_FIELDS.find((f) => errors[f] !== undefined) ?? null;

/** 送出的 multipart 本文。欄位名稱照資料段：settledOn、note、evidence。呼叫前必須已通過 validateSettlement。 */
export function toSettlementFormData(form: SettlementForm): FormData {
  const data = new FormData();
  data.set('settledOn', form.settledOn);
  data.set('note', form.note.trim());
  if (form.evidence) data.set('evidence', form.evidence);
  return data;
}

/** 欄位的無障礙屬性。有錯誤時 aria-invalid 為 true，並引用錯誤文字。 */
export function settlementAriaProps(id: string, error: string | undefined, hint: boolean): { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  const ids = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return { 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}
