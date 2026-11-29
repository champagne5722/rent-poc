import { isCalendarDate } from '../inspection-records/content';
import { isUlid } from '../pg/ulid';
import { REPAIR_PAYERS, type RepairInput } from '../tenancy-records';
import {
  LIABILITY_BASES,
  REPAIR_CHANNELS,
  SETTLEMENT_METHODS,
  type LiabilityBasis,
  type RepairChannel,
  type RepairPayer,
  type RepairRecord,
  type SettlementMethod,
} from './types';

// 修繕紀錄的輸入驗證（MIL-133）。純函式，沒有 I/O。
// 只檢查形狀與資料本身的一致性（日期存在、到期日不早於催告日）。不判斷「期限是否相當」，不判斷「費用該由誰負擔」。

export const MAX_PHOTOS_PER_REPAIR = 20;
/** 承租人報修一次最多幾張照片（MIL-141）。報修之後不能補照片，所以這是整筆報修的上限。 */
export const MAX_PHOTOS_PER_TENANT_REPORT = 3;
export const DESCRIPTION_MAX_CHARS = 2000;
export const LOCATION_MAX_CHARS = 100;
export const RESPONSE_MAX_CHARS = 1000;
export const IMPACT_SCOPE_MAX_CHARS = 200;
export const REPAIRED_BY_MAX_CHARS = 100;
export const CANCEL_REASON_MAX_CHARS = 500;
export const NOTE_MAX_CHARS = 1000;
export const CAPTION_MAX_CHARS = 200;

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const length = (text: string) => [...text].length;

function unknownKeys(input: Record<string, unknown>, allowed: readonly string[]): string | null {
  const unknown = Object.keys(input).filter((k) => !allowed.includes(k));
  return unknown.length > 0 ? `不認得的欄位：${unknown.join('、')}` : null;
}

function readDate(value: unknown, label: string, nullable: boolean): ParseResult<string | null> {
  if (value === null && nullable) return { ok: true, value: null };
  if (typeof value !== 'string' || !isCalendarDate(value)) return { ok: false, error: `${label}必須是 YYYY-MM-DD 的日期${nullable ? '，或 null' : ''}` };
  return { ok: true, value };
}

function readText(value: unknown, label: string, max: number, required = false): ParseResult<string> {
  if (typeof value !== 'string') return { ok: false, error: `${label}必須是文字` };
  const text = value.trim();
  if (required && text === '') return { ok: false, error: `請填${label}` };
  if (length(text) > max) return { ok: false, error: `${label}最長 ${max} 字` };
  return { ok: true, value: text };
}

function readEnum<T extends string>(value: unknown, label: string, allowed: readonly T[], nullable: boolean): ParseResult<T | null> {
  if (value === null && nullable) return { ok: true, value: null };
  if (typeof value !== 'string' || !allowed.includes(value as T)) return { ok: false, error: `${label}必須是 ${allowed.join('、')}${nullable ? '，或 null' : ''}` };
  return { ok: true, value: value as T };
}

// --- 報修（承租人與出租方登錄共用）-----------------------------------------------------------------

export interface ReportInput {
  description: string;
  location: string;
  /** 連結設備附件的列序號（合約凍結的 equipmentAnnex 的 0 起算索引）。 */
  annexRowNo: number | null;
  /** 以下三個欄位只有出租方登錄時能填。承租人報修時固定是平台、今天、本人。 */
  channel: RepairChannel;
  reportedOn: string | null;
  reporterPartyId: string | null;
}

const REPORT_KEYS = ['description', 'location', 'annexRowNo'] as const;
const REPORT_HOST_KEYS = ['channel', 'reportedOn', 'reporterPartyId'] as const;

/** 報修的輸入。承租人報修（allowHostFields 為 false）不能指定管道、報修日與報修人。 */
export function parseReportInput(input: unknown, allowHostFields: boolean): ParseResult<ReportInput> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const unknown = unknownKeys(input, allowHostFields ? [...REPORT_KEYS, ...REPORT_HOST_KEYS] : REPORT_KEYS);
  if (unknown) return { ok: false, error: unknown };

  const description = readText(input.description, '報修內容', DESCRIPTION_MAX_CHARS, true);
  if (!description.ok) return description;
  const location = readText(input.location ?? '', '損壞部位', LOCATION_MAX_CHARS);
  if (!location.ok) return location;
  let annexRowNo: number | null = null;
  if (input.annexRowNo !== undefined && input.annexRowNo !== null) {
    if (!Number.isSafeInteger(input.annexRowNo) || (input.annexRowNo as number) < 0) return { ok: false, error: 'annexRowNo 必須是非負整數，或 null' };
    annexRowNo = input.annexRowNo as number;
  }
  const result: ReportInput = { description: description.value, location: location.value, annexRowNo, channel: 'platform', reportedOn: null, reporterPartyId: null };
  if (allowHostFields) {
    if (input.channel !== undefined) {
      const channel = readEnum(input.channel, '報修管道', REPAIR_CHANNELS, false);
      if (!channel.ok) return channel;
      result.channel = channel.value as RepairChannel;
    }
    if (input.reportedOn !== undefined && input.reportedOn !== null) {
      const date = readDate(input.reportedOn, '報修日', false);
      if (!date.ok) return date;
      result.reportedOn = date.value;
    }
    if (input.reporterPartyId !== undefined && input.reporterPartyId !== null) {
      if (typeof input.reporterPartyId !== 'string' || !isUlid(input.reporterPartyId)) return { ok: false, error: '報修人必須是承租人的 party ID' };
      result.reporterPartyId = input.reporterPartyId;
    }
  }
  return { ok: true, value: result };
}

// --- 已轉知屋主 ---------------------------------------------------------------------------------------

export interface ForwardInput {
  description: string;
  relatedRecordId: string | null;
  reportedOn: string | null;
  reporterPartyId: string | null;
  channel: RepairChannel;
  /** 轉知日。省略時用今天。 */
  lessorNotifiedOn: string | null;
  lessorNotifiedVia: RepairChannel | null;
  lessorRespondedOn: string | null;
  lessorResponse: string;
}

const FORWARD_KEYS = [
  'description',
  'relatedRecordId',
  'reportedOn',
  'reporterPartyId',
  'channel',
  'lessorNotifiedOn',
  'lessorNotifiedVia',
  'lessorRespondedOn',
  'lessorResponse',
] as const;

/** 代管業者記「已轉知屋主」的輸入。 */
export function parseForwardInput(input: unknown): ParseResult<ForwardInput> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const unknown = unknownKeys(input, FORWARD_KEYS);
  if (unknown) return { ok: false, error: unknown };
  const description = readText(input.description, '報修內容', DESCRIPTION_MAX_CHARS, true);
  if (!description.ok) return description;
  const response = readText(input.lessorResponse ?? '', '屋主回覆', RESPONSE_MAX_CHARS);
  if (!response.ok) return response;
  const result: ForwardInput = {
    description: description.value,
    relatedRecordId: null,
    reportedOn: null,
    reporterPartyId: null,
    channel: 'platform',
    lessorNotifiedOn: null,
    lessorNotifiedVia: null,
    lessorRespondedOn: null,
    lessorResponse: response.value,
  };
  if (input.relatedRecordId !== undefined && input.relatedRecordId !== null) {
    if (typeof input.relatedRecordId !== 'string' || !isUlid(input.relatedRecordId)) return { ok: false, error: 'relatedRecordId 必須是修繕紀錄的 ID' };
    result.relatedRecordId = input.relatedRecordId;
  }
  for (const [key, label] of [
    ['reportedOn', '報修日'],
    ['lessorNotifiedOn', '轉知日'],
    ['lessorRespondedOn', '屋主回覆日'],
  ] as const) {
    if (input[key] !== undefined && input[key] !== null) {
      const date = readDate(input[key], label, false);
      if (!date.ok) return date;
      result[key] = date.value;
    }
  }
  if (input.reporterPartyId !== undefined && input.reporterPartyId !== null) {
    if (typeof input.reporterPartyId !== 'string' || !isUlid(input.reporterPartyId)) return { ok: false, error: '報修人必須是承租人的 party ID' };
    result.reporterPartyId = input.reporterPartyId;
  }
  if (input.channel !== undefined) {
    const channel = readEnum(input.channel, '報修管道', REPAIR_CHANNELS, false);
    if (!channel.ok) return channel;
    result.channel = channel.value as RepairChannel;
  }
  if (input.lessorNotifiedVia !== undefined && input.lessorNotifiedVia !== null) {
    const via = readEnum(input.lessorNotifiedVia, '轉知方式', REPAIR_CHANNELS, false);
    if (!via.ok) return via;
    result.lessorNotifiedVia = via.value as RepairChannel;
  }
  return { ok: true, value: result };
}

// --- 處理過程的欄位（完成前都能改）----------------------------------------------------------------------

/** 能在完成前修改的欄位。null 代表清掉。報修內容、報修人與設備附件列寫入後不得修改。 */
export interface DetailsPatch {
  liabilityBasis?: LiabilityBasis | null;
  lessorNotifiedOn?: string | null;
  lessorNotifiedVia?: RepairChannel | null;
  demandOn?: string | null;
  demandVia?: RepairChannel | null;
  demandDeadline?: string | null;
  lessorRespondedOn?: string | null;
  lessorResponse?: string;
  entryNoticeOn?: string | null;
  impactScope?: string;
  impactFrom?: string | null;
  impactTo?: string | null;
  lesseeTerminatedOn?: string | null;
}

const DATE_FIELDS = {
  lessorNotifiedOn: '通知出租人日期',
  demandOn: '催告日',
  demandDeadline: '催告所定期限',
  lessorRespondedOn: '出租人回應日',
  entryNoticeOn: '入內修繕通知日',
  impactFrom: '影響居住的起日',
  impactTo: '影響居住的迄日',
  lesseeTerminatedOn: '承租人終止租賃契約日',
} as const;

const CHANNEL_FIELDS = { lessorNotifiedVia: '通知出租人方式', demandVia: '催告方式' } as const;

export function parseDetailsPatch(input: unknown): ParseResult<DetailsPatch> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const allowed = ['liabilityBasis', 'lessorResponse', 'impactScope', ...Object.keys(DATE_FIELDS), ...Object.keys(CHANNEL_FIELDS)];
  const unknown = unknownKeys(input, allowed);
  if (unknown) return { ok: false, error: `${unknown}。報修內容、報修人與設備附件列寫入後不得修改` };
  const patch: Record<string, string | null> = {};

  for (const [key, label] of Object.entries(DATE_FIELDS)) {
    if (key in input) {
      const date = readDate(input[key], label, true);
      if (!date.ok) return date;
      patch[key] = date.value;
    }
  }
  for (const [key, label] of Object.entries(CHANNEL_FIELDS)) {
    if (key in input) {
      const channel = readEnum(input[key], label, REPAIR_CHANNELS, true);
      if (!channel.ok) return channel;
      patch[key] = channel.value;
    }
  }
  if ('liabilityBasis' in input) {
    const basis = readEnum(input.liabilityBasis, '責任依據', LIABILITY_BASES, true);
    if (!basis.ok) return basis;
    patch.liabilityBasis = basis.value;
  }
  if ('lessorResponse' in input) {
    const text = readText(input.lessorResponse, '出租人回應', RESPONSE_MAX_CHARS);
    if (!text.ok) return text;
    patch.lessorResponse = text.value;
  }
  if ('impactScope' in input) {
    const text = readText(input.impactScope, '影響居住的範圍', IMPACT_SCOPE_MAX_CHARS);
    if (!text.ok) return text;
    patch.impactScope = text.value;
  }
  if (Object.keys(patch).length === 0) return { ok: false, error: '沒有要修改的欄位' };
  return { ok: true, value: patch as DetailsPatch };
}

/** 套用修改後，日期之間的一致性。只擋資料自相矛盾（到期日早於催告日），不判斷期限是否相當。回錯誤訊息或 null。 */
export function checkDetailsConsistency(merged: Pick<RepairRecord, 'demandOn' | 'demandDeadline' | 'impactFrom' | 'impactTo'>): string | null {
  if (merged.demandOn && merged.demandDeadline && merged.demandDeadline < merged.demandOn) return '催告所定期限不得早於催告日';
  if (merged.impactFrom && merged.impactTo && merged.impactTo < merged.impactFrom) return '影響居住的迄日不得早於起日';
  return null;
}

/** 被這次修改碰到的欄位名稱，給稽核事件用（不放內容）。 */
export function patchedFields(patch: DetailsPatch): string[] {
  return Object.keys(patch);
}

// --- 狀態轉移 -------------------------------------------------------------------------------------------

export interface TransitionExtras {
  /** 完成日。省略時用今天。 */
  completedOn: string | null;
  repairedBy: string;
  advancedBy: RepairPayer | null;
  settlementMethod: SettlementMethod | null;
  settlementOn: string | null;
  /** 取消原因。 */
  reason: string;
}

export interface TransitionRequest {
  /** 交給純函式 decideRepairTransition。complete 的 cost 與 payer 原樣傳入，由純函式回報缺哪一項。 */
  input: RepairInput;
  extras: TransitionExtras;
}

const EXTRA_KEYS = ['completedOn', 'repairedBy', 'advancedBy', 'settlementMethod', 'settlementOn', 'reason'] as const;

/** body：{ type: 'start' | 'complete' | 'cancel', ...}。complete 帶 cost 與 payer，其他欄位選填。 */
export function parseTransition(input: unknown): ParseResult<TransitionRequest> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const type = input.type;
  if (type !== 'start' && type !== 'complete' && type !== 'cancel') return { ok: false, error: 'type 必須是 start、complete 或 cancel' };
  const allowed = type === 'complete' ? ['type', 'cost', 'payer', ...EXTRA_KEYS.filter((k) => k !== 'reason')] : type === 'cancel' ? ['type', 'reason'] : ['type'];
  const unknown = unknownKeys(input, allowed);
  if (unknown) return { ok: false, error: unknown };

  const extras: TransitionExtras = { completedOn: null, repairedBy: '', advancedBy: null, settlementMethod: null, settlementOn: null, reason: '' };
  if (type === 'cancel' && input.reason !== undefined) {
    const reason = readText(input.reason, '取消原因', CANCEL_REASON_MAX_CHARS);
    if (!reason.ok) return reason;
    extras.reason = reason.value;
  }
  if (type === 'complete') {
    if (input.completedOn !== undefined && input.completedOn !== null) {
      const date = readDate(input.completedOn, '完成日', false);
      if (!date.ok) return date;
      extras.completedOn = date.value;
    }
    if (input.settlementOn !== undefined && input.settlementOn !== null) {
      const date = readDate(input.settlementOn, '償還或扣租金日', false);
      if (!date.ok) return date;
      extras.settlementOn = date.value;
    }
    if (input.repairedBy !== undefined) {
      const text = readText(input.repairedBy, '完成人', REPAIRED_BY_MAX_CHARS);
      if (!text.ok) return text;
      extras.repairedBy = text.value;
    }
    if (input.advancedBy !== undefined && input.advancedBy !== null) {
      const payer = readEnum(input.advancedBy, '墊付人', REPAIR_PAYERS, false);
      if (!payer.ok) return payer;
      extras.advancedBy = payer.value as RepairPayer;
    }
    if (input.settlementMethod !== undefined && input.settlementMethod !== null) {
      const method = readEnum(input.settlementMethod, '償還或扣租金的方式', SETTLEMENT_METHODS, false);
      if (!method.ok) return method;
      extras.settlementMethod = method.value as SettlementMethod;
    }
    return { ok: true, value: { input: { type, cost: input.cost, payer: input.payer } as unknown as RepairInput, extras } };
  }
  return { ok: true, value: { input: { type } as RepairInput, extras } };
}

// --- 內部備註 -------------------------------------------------------------------------------------------

export function parseNoteBody(input: unknown): ParseResult<string> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const unknown = unknownKeys(input, ['body']);
  if (unknown) return { ok: false, error: unknown };
  return readText(input.body, '備註', NOTE_MAX_CHARS, true);
}

/** 照片說明。 */
export function parseCaption(value: unknown): ParseResult<string> {
  if (value === undefined || value === null) return { ok: true, value: '' };
  return readText(value, '照片說明', CAPTION_MAX_CHARS);
}
