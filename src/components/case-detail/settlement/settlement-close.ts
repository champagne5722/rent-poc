// 新版案件詳情「結算」頁籤的結案表單（#1043，規格 #1028 的 R2，API 在 #1038）。純函式，沒有 I/O。
// 沿用舊表單的結算日、備註與證明檔檢查（components/settlement/settlement-form），另加未結原因：
// 押金餘額不是 0 時必填，最多 200 字（UNSETTLED_REASON_MAX）。要不要填由伺服器回的 meta.unsettledReasonRequired 決定。

import { UNSETTLED_REASON_MAX } from '@/lib/case-settlement/types';
import { emptySettlementForm, toSettlementFormData, validateSettlement, type SettlementErrors, type SettlementForm } from '@/components/settlement/settlement-form';

export interface CloseForm extends SettlementForm {
  unsettledReason: string;
}

export interface CloseErrors extends SettlementErrors {
  unsettledReason?: string;
}

/** 畫面由上到下的欄位順序。第一個有錯的欄位拿到焦點。 */
export const CLOSE_FIELDS = ['settledOn', 'note', 'unsettledReason', 'evidence'] as const;
export type CloseField = (typeof CLOSE_FIELDS)[number];

export const UNSETTLED_REASON_ERRORS = {
  required: '押金餘額不是 0，請填未結原因。',
  tooLong: `未結原因最多 ${UNSETTLED_REASON_MAX} 字。`,
} as const;

export const emptyCloseForm = (today: string): CloseForm => ({ ...emptySettlementForm(today), unsettledReason: '' });

export function validateClose(form: CloseForm, today: string, reasonRequired: boolean): CloseErrors {
  const errors: CloseErrors = validateSettlement(form, today);
  if (!reasonRequired) return errors;
  const reason = form.unsettledReason.trim();
  if (reason === '') errors.unsettledReason = UNSETTLED_REASON_ERRORS.required;
  else if ([...reason].length > UNSETTLED_REASON_MAX) errors.unsettledReason = UNSETTLED_REASON_ERRORS.tooLong;
  return errors;
}

export const firstCloseError = (errors: CloseErrors): CloseField | null => CLOSE_FIELDS.find((f) => errors[f] !== undefined) ?? null;

/** 送出的 multipart 本文。呼叫前必須已通過 validateClose。不要求未結原因時不帶這個欄位。 */
export function toCloseFormData(form: CloseForm, reasonRequired: boolean): FormData {
  const data = toSettlementFormData(form);
  if (reasonRequired) data.set('unsettledReason', form.unsettledReason.trim());
  return data;
}
