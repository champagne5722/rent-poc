// 記催告表單的狀態與檢查（MIL-136 畫面段）。純函式，沒有 I/O。
// 所定期限沒有預設值，也不判斷期限是否相當。畫面只檢查格式與「所定期限必須在今天之後」「催告日不得晚於今天」。
// 伺服器用資料庫的台北日期做最後的判斷（org.inspection_today()），畫面不判斷是否逾期。

import { DEMAND_CONTENT_MAX_CHARS } from '@/lib/inspection-records/content';
import { DEMAND_METHODS, type DemandMethod } from '@/lib/inspection-records/types';

export interface DemandForm {
  noticedOn: string;
  deadlineOn: string;
  method: DemandMethod | '';
  content: string;
}

export interface DemandErrors {
  noticedOn?: string;
  deadlineOn?: string;
  method?: string;
  content?: string;
}

export const DEMAND_FIELDS = ['noticedOn', 'deadlineOn', 'method', 'content'] as const;
export type DemandField = (typeof DEMAND_FIELDS)[number];

const TAIPEI_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Taipei', year: 'numeric', month: '2-digit', day: '2-digit' });

/** 台北時間的今天，YYYY-MM-DD。 */
export function todayInTaipei(now: Date = new Date()): string {
  const parts = Object.fromEntries(TAIPEI_DATE.formatToParts(now).map((p) => [p.type, p.value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}

/** 催告日預設今天。所定期限、送達方式與內容沒有預設值。 */
export const emptyDemandForm = (today: string): DemandForm => ({ noticedOn: today, deadlineOn: '', method: '', content: '' });

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function isCalendarDate(text: string): boolean {
  if (!DATE.test(text)) return false;
  const [y, m, d] = text.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export function validateDemand(form: DemandForm, today: string): DemandErrors {
  const errors: DemandErrors = {};
  if (form.noticedOn === '' || !isCalendarDate(form.noticedOn)) errors.noticedOn = '請填催告日。';
  else if (form.noticedOn > today) errors.noticedOn = '催告日不得晚於今天。';

  if (form.deadlineOn === '' || !isCalendarDate(form.deadlineOn)) errors.deadlineOn = '請填所定期限。';
  else if (form.deadlineOn <= today) errors.deadlineOn = '所定期限必須在今天之後。';
  else if (!errors.noticedOn && form.deadlineOn <= form.noticedOn) errors.deadlineOn = '所定期限必須在催告日之後。';

  if (form.method === '' || !(DEMAND_METHODS as readonly string[]).includes(form.method)) errors.method = '請選擇送達方式。';

  const content = form.content.trim();
  if (content === '') errors.content = '請填催告內容。';
  else if ([...content].length > DEMAND_CONTENT_MAX_CHARS) errors.content = `催告內容最長 ${DEMAND_CONTENT_MAX_CHARS} 字。`;
  return errors;
}

export const hasDemandErrors = (errors: DemandErrors): boolean => Object.values(errors).some((v) => v !== undefined);

/** 第一個有錯的欄位，依畫面由上到下的順序。 */
export const firstDemandError = (errors: DemandErrors): DemandField | null => DEMAND_FIELDS.find((f) => errors[f] !== undefined) ?? null;

/** 送出的 body。呼叫前必須已通過 validateDemand。 */
export function toDemandBody(form: DemandForm): { noticedOn: string; deadlineOn: string; method: DemandMethod; content: string } {
  return { noticedOn: form.noticedOn, deadlineOn: form.deadlineOn, method: form.method as DemandMethod, content: form.content.trim() };
}

/** 欄位的無障礙屬性。有錯誤時 aria-invalid 為 true，並引用錯誤文字。沒有錯誤時兩者都省略。 */
export function demandAriaProps(
  id: string,
  error: string | undefined,
  hint: boolean,
): { 'aria-invalid': true | undefined; 'aria-describedby': string | undefined } {
  const ids = [error ? `${id}-error` : null, hint ? `${id}-hint` : null].filter(Boolean).join(' ');
  return { 'aria-invalid': error ? true : undefined, 'aria-describedby': ids || undefined };
}
