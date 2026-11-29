// 修繕紀錄各表單的狀態與驗證（MIL-133 畫面段）。純函式，沒有 I/O，也不依賴 React。
// 欄位規則與伺服器的 src/lib/repairs/content.ts 一致。伺服器仍然是最後一道檢查，這裡只負責讓使用者早一點看到問題。
// 這裡只檢查形狀與資料自相矛盾（到期日早於催告日）。不判斷期限是否相當，不給預設天數，不推論誰該付費。

import { isCalendarDate } from '@/lib/inspection-records/content';
import {
  CANCEL_REASON_MAX_CHARS,
  DESCRIPTION_MAX_CHARS,
  IMPACT_SCOPE_MAX_CHARS,
  LOCATION_MAX_CHARS,
  NOTE_MAX_CHARS,
  REPAIRED_BY_MAX_CHARS,
  RESPONSE_MAX_CHARS,
  type DetailsPatch,
} from '@/lib/repairs/content';
import { REPAIR_CHANNELS, LIABILITY_BASES, SETTLEMENT_METHODS, type LiabilityBasis, type RepairChannel, type RepairRecord, type SettlementMethod } from '@/lib/repairs/types';
import { REPAIR_PAYERS, type RepairPayer } from '@/lib/tenancy-records';
import type { ForwardBody, ReportBody, TransitionBody } from './repair-api';

/** 欄位名稱對錯誤文字。沒有錯誤的欄位不出現。 */
export type FieldErrors = Record<string, string>;

const len = (text: string): number => [...text.trim()].length;
const isChannel = (v: string): v is RepairChannel => (REPAIR_CHANNELS as readonly string[]).includes(v);
const isPayer = (v: string): v is RepairPayer => (REPAIR_PAYERS as readonly string[]).includes(v);

function checkDate(errors: FieldErrors, key: string, value: string, label: string): void {
  if (value.trim() !== '' && !isCalendarDate(value.trim())) errors[key] = `${label}必須是存在的日期，格式是 YYYY-MM-DD`;
}

function checkLength(errors: FieldErrors, key: string, value: string, label: string, max: number): void {
  if (len(value) > max) errors[key] = `${label}最長 ${max} 字，請刪減`;
}

/** 欄位 ID。label、錯誤說明與焦點移動共用。 */
export const fieldId = (scope: string, name: string): string => `${scope}-${name}`;
export const errorId = (scope: string, name: string): string => `${scope}-${name}-error`;

/** 錯誤欄位中，依表單欄位順序的第一個。送出失敗時把焦點移到它。 */
export function firstErrorField(errors: FieldErrors, order: readonly string[]): string | null {
  return order.find((key) => errors[key] !== undefined) ?? null;
}

// --- 登錄修繕 ----------------------------------------------------------------------------------------------

export interface ReportForm {
  description: string;
  location: string;
  /** 對應設備的列序號文字，空字串代表不指定。 */
  annexRowNo: string;
  channel: string;
  reportedOn: string;
  /** 空字串代表「主辦組織代為登錄」。 */
  reporterPartyId: string;
}

export const REPORT_FIELD_ORDER = ['description', 'location', 'annexRowNo', 'channel', 'reportedOn', 'reporterPartyId'] as const;

export const emptyReportForm = (): ReportForm => ({ description: '', location: '', annexRowNo: '', channel: '', reportedOn: '', reporterPartyId: '' });

export function validateReport(form: ReportForm): FieldErrors {
  const errors: FieldErrors = {};
  if (form.description.trim() === '') errors.description = '請填報修內容';
  checkLength(errors, 'description', form.description, '報修內容', DESCRIPTION_MAX_CHARS);
  checkLength(errors, 'location', form.location, '損壞部位', LOCATION_MAX_CHARS);
  if (form.channel === '') errors.channel = '請選報修管道';
  else if (!isChannel(form.channel)) errors.channel = '報修管道不在選項內';
  checkDate(errors, 'reportedOn', form.reportedOn, '報修日');
  return errors;
}

/** 轉成 POST 的 body。表單必須已通過 validateReport。沒填的選填欄位不送。 */
export function toReportBody(form: ReportForm): ReportBody {
  const body: ReportBody = { description: form.description.trim(), channel: form.channel as RepairChannel };
  if (form.location.trim() !== '') body.location = form.location.trim();
  if (form.annexRowNo !== '') body.annexRowNo = Number(form.annexRowNo);
  if (form.reportedOn.trim() !== '') body.reportedOn = form.reportedOn.trim();
  if (form.reporterPartyId !== '') body.reporterPartyId = form.reporterPartyId;
  return body;
}

// --- 處理過程 ----------------------------------------------------------------------------------------------

/** 處理過程的欄位。每個欄位都是字串，空字串代表沒填。 */
export interface ProcessForm {
  liabilityBasis: string;
  lessorNotifiedOn: string;
  lessorNotifiedVia: string;
  demandOn: string;
  demandVia: string;
  demandDeadline: string;
  lessorRespondedOn: string;
  lessorResponse: string;
  entryNoticeOn: string;
  impactScope: string;
  impactFrom: string;
  impactTo: string;
  lesseeTerminatedOn: string;
}

export const PROCESS_FIELD_ORDER = [
  'liabilityBasis',
  'lessorNotifiedOn',
  'lessorNotifiedVia',
  'demandOn',
  'demandVia',
  'demandDeadline',
  'lessorRespondedOn',
  'lessorResponse',
  'entryNoticeOn',
  'impactScope',
  'impactFrom',
  'impactTo',
  'lesseeTerminatedOn',
] as const satisfies readonly (keyof ProcessForm)[];

const PROCESS_DATE_KEYS = ['lessorNotifiedOn', 'demandOn', 'demandDeadline', 'lessorRespondedOn', 'entryNoticeOn', 'impactFrom', 'impactTo', 'lesseeTerminatedOn'] as const;
const PROCESS_CHANNEL_KEYS = ['lessorNotifiedVia', 'demandVia'] as const;
const PROCESS_DATE_LABELS: Record<(typeof PROCESS_DATE_KEYS)[number], string> = {
  lessorNotifiedOn: '通知出租人的日期',
  demandOn: '催告日',
  demandDeadline: '催告所定期限',
  lessorRespondedOn: '出租人回應日',
  entryNoticeOn: '入內修繕通知日',
  impactFrom: '影響居住的起日',
  impactTo: '影響居住的迄日',
  lesseeTerminatedOn: '承租人終止租約日',
};

export function processFormFromRecord(record: RepairRecord): ProcessForm {
  return {
    liabilityBasis: record.liabilityBasis ?? '',
    lessorNotifiedOn: record.lessorNotifiedOn ?? '',
    lessorNotifiedVia: record.lessorNotifiedVia ?? '',
    demandOn: record.demandOn ?? '',
    demandVia: record.demandVia ?? '',
    demandDeadline: record.demandDeadline ?? '',
    lessorRespondedOn: record.lessorRespondedOn ?? '',
    lessorResponse: record.lessorResponse,
    entryNoticeOn: record.entryNoticeOn ?? '',
    impactScope: record.impactScope,
    impactFrom: record.impactFrom ?? '',
    impactTo: record.impactTo ?? '',
    lesseeTerminatedOn: record.lesseeTerminatedOn ?? '',
  };
}

export function validateProcess(form: ProcessForm): FieldErrors {
  const errors: FieldErrors = {};
  for (const key of PROCESS_DATE_KEYS) checkDate(errors, key, form[key], PROCESS_DATE_LABELS[key]);
  for (const key of PROCESS_CHANNEL_KEYS) {
    if (form[key] !== '' && !isChannel(form[key])) errors[key] = '方式不在選項內';
  }
  if (form.liabilityBasis !== '' && !(LIABILITY_BASES as readonly string[]).includes(form.liabilityBasis)) errors.liabilityBasis = '責任依據不在選項內';
  checkLength(errors, 'lessorResponse', form.lessorResponse, '出租人回應', RESPONSE_MAX_CHARS);
  checkLength(errors, 'impactScope', form.impactScope, '影響居住的範圍', IMPACT_SCOPE_MAX_CHARS);
  // 只擋資料自相矛盾，與伺服器的 checkDetailsConsistency 一致。不判斷期限是否相當
  const demandOn = form.demandOn.trim();
  const deadline = form.demandDeadline.trim();
  if (!errors.demandDeadline && !errors.demandOn && demandOn !== '' && deadline !== '' && deadline < demandOn) errors.demandDeadline = '催告所定期限不能早於催告日';
  const from = form.impactFrom.trim();
  const to = form.impactTo.trim();
  if (!errors.impactTo && !errors.impactFrom && from !== '' && to !== '' && to < from) errors.impactTo = '影響居住的迄日不能早於起日';
  return errors;
}

/** 轉成 PATCH 的 body：只送和伺服器上不同的欄位，清掉的欄位送 null。沒有任何變動時回 null。 */
export function toProcessPatch(form: ProcessForm, record: RepairRecord): DetailsPatch | null {
  const saved = processFormFromRecord(record);
  const patch: Record<string, string | null> = {};
  for (const key of PROCESS_FIELD_ORDER) {
    const next = form[key].trim();
    if (next === saved[key].trim()) continue;
    if (key === 'lessorResponse' || key === 'impactScope') patch[key] = next;
    else patch[key] = next === '' ? null : next;
  }
  return Object.keys(patch).length === 0 ? null : (patch as DetailsPatch);
}

// --- 完成與取消 ----------------------------------------------------------------------------------------------

export interface CompleteForm {
  cost: string;
  payer: string;
  completedOn: string;
  repairedBy: string;
  advancedBy: string;
  settlementMethod: string;
  settlementOn: string;
}

export const COMPLETE_FIELD_ORDER = ['cost', 'payer', 'completedOn', 'repairedBy', 'advancedBy', 'settlementMethod', 'settlementOn'] as const;

export const emptyCompleteForm = (): CompleteForm => ({ cost: '', payer: '', completedOn: '', repairedBy: '', advancedBy: '', settlementMethod: '', settlementOn: '' });

/** 費用文字轉成整數。空字串、小數、負數與非數字都回錯誤文字。0 是合法的費用。 */
export function parseCost(text: string): { ok: true; value: number } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: false, error: '請填費用，沒有費用請填 0' };
  if (!/^\d+$/.test(trimmed)) return { ok: false, error: '費用必須是 0 以上的整數新台幣元，例如 1500' };
  const value = Number(trimmed);
  if (!Number.isSafeInteger(value)) return { ok: false, error: '費用太大，請確認金額' };
  return { ok: true, value };
}

export function validateComplete(form: CompleteForm, record: Pick<RepairRecord, 'reportedOn'>): FieldErrors {
  const errors: FieldErrors = {};
  const cost = parseCost(form.cost);
  if (!cost.ok) errors.cost = cost.error;
  if (form.payer === '') errors.payer = '請選付款方';
  else if (!isPayer(form.payer)) errors.payer = '付款方不在選項內';
  checkDate(errors, 'completedOn', form.completedOn, '完成日');
  if (!errors.completedOn && form.completedOn.trim() !== '' && form.completedOn.trim() < record.reportedOn) errors.completedOn = '完成日不能早於報修日';
  checkLength(errors, 'repairedBy', form.repairedBy, '完成人', REPAIRED_BY_MAX_CHARS);
  if (form.advancedBy !== '' && !isPayer(form.advancedBy)) errors.advancedBy = '墊付人不在選項內';
  if (form.settlementMethod !== '' && !(SETTLEMENT_METHODS as readonly string[]).includes(form.settlementMethod)) errors.settlementMethod = '償還方式不在選項內';
  checkDate(errors, 'settlementOn', form.settlementOn, '償還日');
  return errors;
}

/** 轉成 transition 的 body。表單必須已通過 validateComplete。 */
export function toCompleteBody(form: CompleteForm): Extract<TransitionBody, { type: 'complete' }> {
  const cost = parseCost(form.cost);
  const body: Extract<TransitionBody, { type: 'complete' }> = { type: 'complete', cost: cost.ok ? cost.value : 0, payer: form.payer };
  if (form.completedOn.trim() !== '') body.completedOn = form.completedOn.trim();
  if (form.repairedBy.trim() !== '') body.repairedBy = form.repairedBy.trim();
  if (form.advancedBy !== '') body.advancedBy = form.advancedBy;
  if (form.settlementMethod !== '') body.settlementMethod = form.settlementMethod;
  if (form.settlementOn.trim() !== '') body.settlementOn = form.settlementOn.trim();
  return body;
}

export function validateCancelReason(reason: string): FieldErrors {
  const errors: FieldErrors = {};
  checkLength(errors, 'reason', reason, '取消原因', CANCEL_REASON_MAX_CHARS);
  return errors;
}

export function toCancelBody(reason: string): Extract<TransitionBody, { type: 'cancel' }> {
  return reason.trim() === '' ? { type: 'cancel' } : { type: 'cancel', reason: reason.trim() };
}

// --- 內部備註 ----------------------------------------------------------------------------------------------

export function validateNote(body: string): FieldErrors {
  const errors: FieldErrors = {};
  if (body.trim() === '') errors.body = '請填備註內容';
  checkLength(errors, 'body', body, '備註', NOTE_MAX_CHARS);
  return errors;
}

// --- 已轉知屋主 ----------------------------------------------------------------------------------------------

export interface ForwardForm {
  description: string;
  relatedRecordId: string;
  reporterPartyId: string;
  channel: string;
  reportedOn: string;
  lessorNotifiedOn: string;
  lessorNotifiedVia: string;
  lessorRespondedOn: string;
  lessorResponse: string;
}

export const FORWARD_FIELD_ORDER = [
  'description',
  'relatedRecordId',
  'reporterPartyId',
  'channel',
  'reportedOn',
  'lessorNotifiedOn',
  'lessorNotifiedVia',
  'lessorRespondedOn',
  'lessorResponse',
] as const satisfies readonly (keyof ForwardForm)[];

export const emptyForwardForm = (): ForwardForm => ({
  description: '',
  relatedRecordId: '',
  reporterPartyId: '',
  channel: '',
  reportedOn: '',
  lessorNotifiedOn: '',
  lessorNotifiedVia: '',
  lessorRespondedOn: '',
  lessorResponse: '',
});

export function validateForward(form: ForwardForm): FieldErrors {
  const errors: FieldErrors = {};
  if (form.description.trim() === '') errors.description = '請填轉知的報修內容';
  checkLength(errors, 'description', form.description, '報修內容', DESCRIPTION_MAX_CHARS);
  if (form.channel !== '' && !isChannel(form.channel)) errors.channel = '報修管道不在選項內';
  if (form.lessorNotifiedVia !== '' && !isChannel(form.lessorNotifiedVia)) errors.lessorNotifiedVia = '轉知方式不在選項內';
  checkDate(errors, 'reportedOn', form.reportedOn, '報修日');
  checkDate(errors, 'lessorNotifiedOn', form.lessorNotifiedOn, '轉知日');
  checkDate(errors, 'lessorRespondedOn', form.lessorRespondedOn, '屋主回覆日');
  checkLength(errors, 'lessorResponse', form.lessorResponse, '屋主回覆', RESPONSE_MAX_CHARS);
  return errors;
}

export function toForwardBody(form: ForwardForm): ForwardBody {
  const body: ForwardBody = { description: form.description.trim() };
  if (form.relatedRecordId !== '') body.relatedRecordId = form.relatedRecordId;
  if (form.reporterPartyId !== '') body.reporterPartyId = form.reporterPartyId;
  if (form.channel !== '') body.channel = form.channel as RepairChannel;
  if (form.reportedOn.trim() !== '') body.reportedOn = form.reportedOn.trim();
  if (form.lessorNotifiedOn.trim() !== '') body.lessorNotifiedOn = form.lessorNotifiedOn.trim();
  if (form.lessorNotifiedVia !== '') body.lessorNotifiedVia = form.lessorNotifiedVia as RepairChannel;
  if (form.lessorRespondedOn.trim() !== '') body.lessorRespondedOn = form.lessorRespondedOn.trim();
  if (form.lessorResponse.trim() !== '') body.lessorResponse = form.lessorResponse.trim();
  return body;
}

// --- 選項 --------------------------------------------------------------------------------------------------

export const LIABILITY_BASIS_VALUES: readonly LiabilityBasis[] = LIABILITY_BASES;
export const SETTLEMENT_METHOD_VALUES: readonly SettlementMethod[] = SETTLEMENT_METHODS;
export const CHANNEL_VALUES: readonly RepairChannel[] = REPAIR_CHANNELS;
export const PAYER_VALUES: readonly RepairPayer[] = REPAIR_PAYERS;
