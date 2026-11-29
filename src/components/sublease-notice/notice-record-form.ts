// 記錄系統外的書面通知的表單狀態與檢查（MIL-259 畫面段）。純函式，沒有 I/O。
// 畫面只檢查格式與「通知日期不能晚於今天」。伺服器用資料庫的台北日期做最後的判斷。

import { isNoticeMethod, NOTICE_RECORD_EVIDENCE_MAX_BYTES, NOTICE_RECORD_NOTE_MAX, type NoticeMethod } from '@/lib/sublease-owner-notice/external-record-types';
import { OWNER_NOTICE_RECORD_ERRORS } from '@/lib/labels/lease-family-labels';

export interface NoticeRecordForm {
  notifiedOn: string;
  method: NoticeMethod | null;
  note: string;
  evidence: File | null;
}

export interface NoticeRecordErrors {
  notifiedOn?: string;
  method?: string;
  note?: string;
  evidence?: string;
}

export const NOTICE_RECORD_FIELDS = ['notifiedOn', 'method', 'note', 'evidence'] as const;
export type NoticeRecordField = (typeof NOTICE_RECORD_FIELDS)[number];

const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 台北時間的今天，YYYY-MM-DD。 */
export function todayInTaipei(now: Date = new Date()): string {
  const parts = Object.fromEntries(TAIPEI_DATE.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 通知日期預設今天，沒有選通知方式，備註空白，沒有憑證。 */
export const emptyNoticeRecordForm = (today: string): NoticeRecordForm => ({ notifiedOn: today, method: null, note: '', evidence: null });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 憑證的檢查。類型看瀏覽器回報的值，伺服器另外看檔頭。只收 PDF。 */
export function validateNoticeEvidence(file: Pick<File, 'type' | 'size'> | null): string | undefined {
  if (!file) return undefined;
  if (file.type !== 'application/pdf') return OWNER_NOTICE_RECORD_ERRORS.evidenceType;
  if (file.size > NOTICE_RECORD_EVIDENCE_MAX_BYTES) return OWNER_NOTICE_RECORD_ERRORS.evidenceSize;
  return undefined;
}

export function validateNoticeRecord(form: NoticeRecordForm, today: string): NoticeRecordErrors {
  const errors: NoticeRecordErrors = {};
  if (form.notifiedOn === '' || !isCalendarDate(form.notifiedOn)) errors.notifiedOn = OWNER_NOTICE_RECORD_ERRORS.notifiedOnRequired;
  else if (form.notifiedOn > today) errors.notifiedOn = OWNER_NOTICE_RECORD_ERRORS.notifiedOnFuture;

  if (!isNoticeMethod(form.method)) errors.method = OWNER_NOTICE_RECORD_ERRORS.methodRequired;

  if ([...form.note.trim()].length > NOTICE_RECORD_NOTE_MAX) errors.note = OWNER_NOTICE_RECORD_ERRORS.noteTooLong(NOTICE_RECORD_NOTE_MAX);

  const evidence = validateNoticeEvidence(form.evidence);
  if (evidence) errors.evidence = evidence;
  return errors;
}

export const hasNoticeRecordErrors = (errors: NoticeRecordErrors): boolean => Object.values(errors).some((v) => v !== undefined);

/** 第一個有錯的欄位，依畫面由上到下的順序。 */
export const firstNoticeRecordError = (errors: NoticeRecordErrors): NoticeRecordField | null => NOTICE_RECORD_FIELDS.find((f) => errors[f] !== undefined) ?? null;

/** 送出的 multipart 本文。欄位名稱照資料段：notifiedOn、method、note、evidence。呼叫前必須已通過 validateNoticeRecord。 */
export function toNoticeRecordFormData(form: NoticeRecordForm): FormData {
  const data = new FormData();
  data.set('notifiedOn', form.notifiedOn);
  data.set('method', form.method ?? '');
  const note = form.note.trim();
  if (note !== '') data.set('note', note);
  if (form.evidence) data.set('evidence', form.evidence);
  return data;
}

/** 欄位的無障礙屬性。有錯誤時 aria-invalid 為 true，並引用錯誤文字。 */
export function noticeRecordAriaProps(id: string, error: string | undefined, hint: boolean): { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  const ids = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return { 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}
