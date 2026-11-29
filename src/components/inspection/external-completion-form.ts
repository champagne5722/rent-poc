// 「記錄證明在系統外完成」表單的狀態與檢查（MIL-254 畫面段）。純函式，沒有 I/O。
// 畫面只檢查格式與「完成日期不能晚於今天」。伺服器用台北日期做最後的判斷，並看掃描檔的檔頭。

import { EXTERNAL_COMPLETION_NOTE_MAX, EXTERNAL_COMPLETION_SCAN_MAX_BYTES } from '@/lib/inspection-external-completion/types';
import { EXTERNAL_COMPLETION_FIELD_ERRORS } from '@/lib/labels/inspection-external-completion-labels';

export interface ExternalCompletionForm {
  completedOn: string;
  note: string;
  scan: File | null;
}

export interface ExternalCompletionErrors {
  completedOn?: string;
  note?: string;
  scan?: string;
}

export const EXTERNAL_COMPLETION_FIELDS = ['completedOn', 'note', 'scan'] as const;
export type ExternalCompletionField = (typeof EXTERNAL_COMPLETION_FIELDS)[number];

const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 台北時間的今天，YYYY-MM-DD。 */
export function todayInTaipei(now: Date = new Date()): string {
  const parts = Object.fromEntries(TAIPEI_DATE.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 完成日期預設今天，備註空白，沒有掃描檔。 */
export const emptyExternalCompletionForm = (today: string): ExternalCompletionForm => ({ completedOn: today, note: '', scan: null });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 掃描檔的檢查。類型看瀏覽器回報的值（只收 PDF），伺服器另外看檔頭。 */
export function validateScan(file: Pick<File, 'type' | 'size'> | null): string | undefined {
  if (!file) return undefined;
  if (file.type !== 'application/pdf') return EXTERNAL_COMPLETION_FIELD_ERRORS.scanType;
  if (file.size > EXTERNAL_COMPLETION_SCAN_MAX_BYTES) return EXTERNAL_COMPLETION_FIELD_ERRORS.scanSize;
  return undefined;
}

export function validateExternalCompletion(form: ExternalCompletionForm, today: string): ExternalCompletionErrors {
  const errors: ExternalCompletionErrors = {};
  if (form.completedOn === '' || !isCalendarDate(form.completedOn)) errors.completedOn = EXTERNAL_COMPLETION_FIELD_ERRORS.completedOnRequired;
  else if (form.completedOn > today) errors.completedOn = EXTERNAL_COMPLETION_FIELD_ERRORS.completedOnFuture;

  const note = form.note.trim();
  if (note === '') errors.note = EXTERNAL_COMPLETION_FIELD_ERRORS.noteRequired;
  else if ([...note].length > EXTERNAL_COMPLETION_NOTE_MAX) errors.note = EXTERNAL_COMPLETION_FIELD_ERRORS.noteTooLong(EXTERNAL_COMPLETION_NOTE_MAX);

  const scan = validateScan(form.scan);
  if (scan) errors.scan = scan;
  return errors;
}

export const hasExternalCompletionErrors = (errors: ExternalCompletionErrors): boolean => Object.values(errors).some((v) => v !== undefined);

/** 第一個有錯的欄位，依畫面由上到下的順序。 */
export const firstExternalCompletionError = (errors: ExternalCompletionErrors): ExternalCompletionField | null =>
  EXTERNAL_COMPLETION_FIELDS.find((f) => errors[f] !== undefined) ?? null;

/** 送出的 multipart 本文。欄位名稱照資料段：completedOn、note、scan。呼叫前必須已通過檢查。 */
export function toExternalCompletionFormData(form: ExternalCompletionForm): FormData {
  const data = new FormData();
  data.set('completedOn', form.completedOn);
  data.set('note', form.note.trim());
  if (form.scan) data.set('scan', form.scan);
  return data;
}

/** 欄位的無障礙屬性。有錯誤時 aria-invalid 為 true，並引用錯誤文字。 */
export function externalCompletionAriaProps(id: string, error: string | undefined, hint: boolean): { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  const ids = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return { 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}
