import { contractEquipmentAnnex } from '../equipment';
import type { HandoverRecordContent } from '../tenancy-records';
import type { EquipmentAnnexSnapshot } from '../types';
import { DEMAND_METHODS, type DemandMethod, type InspectionMeters, type InspectionRecord, type InspectionRow } from './types';

// 點交內容的輸入驗證與快照（MIL-135）。純函式，沒有 I/O。

export const MAX_EQUIPMENT_ROWS = 100;
export const MAX_PHOTOS_PER_RECORD = 40;
export const MAX_PHOTOS_PER_SUPPLEMENT = 3;
export const CONDITION_MAX_CHARS = 100;
export const ROW_NOTE_MAX_CHARS = 500;
export const RECORD_NOTE_MAX_CHARS = 2000;
export const SUPPLEMENT_MAX_CHARS = 2000;
export const CAPTION_MAX_CHARS = 200;
export const METER_MAX = 999_999_999.999;

/**
 * 從合約凍結的設備附件快照整列（事實檔 F2）。rowNo 是 contractEquipmentAnnex() 回傳陣列的 0 起算索引。
 * 超過 MAX_EQUIPMENT_ROWS 列時回 null（資料有誤，不截斷）。
 */
export function snapshotEquipmentRows(fields: EquipmentAnnexSnapshot): InspectionRow[] | null {
  const annex = contractEquipmentAnnex(fields);
  if (annex.length > MAX_EQUIPMENT_ROWS) return null;
  return annex.map((row, rowNo) => ({
    rowNo,
    movableId: row.movableId,
    provider: row.provider,
    name: row.name,
    quantity: row.quantity,
    repair: row.repair,
    condition: '',
    note: '',
  }));
}

export interface DraftPatch {
  inspectedOn?: string | null;
  meters?: Partial<Record<keyof InspectionMeters, number | null>>;
  /** currentMovableId 只有退租清點能改：現在的那一件，null 是不在這個租賃單位。 */
  rows?: { rowNo: number; condition?: string; note?: string; currentMovableId?: string | null }[];
  note?: string;
}

export type ParseResult<T> = { ok: true; value: T } | { ok: false; error: string };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** YYYY-MM-DD，而且是日曆上存在的日期。 */
export function isCalendarDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

function parseMeter(value: unknown, label: string): ParseResult<number | null> {
  if (value === null) return { ok: true, value: null };
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > METER_MAX) {
    return { ok: false, error: `${label}度數必須是 0 到 ${METER_MAX} 的數字，或 null` };
  }
  // 資料庫存到小數第三位。超過的位數直接拒絕，不靜默四捨五入
  if (Math.round(value * 1000) / 1000 !== value) return { ok: false, error: `${label}度數最多到小數第三位` };
  return { ok: true, value };
}

const METER_LABELS: Record<keyof InspectionMeters, string> = { electricity: '電表', gas: '瓦斯表', water: '水表' };

/** 草稿的修改內容。只收已知欄位，未知欄位拒絕，避免呼叫端以為改到了。 */
export function parseDraftPatch(input: unknown): ParseResult<DraftPatch> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const allowed = new Set(['inspectedOn', 'meters', 'rows', 'note']);
  const unknown = Object.keys(input).filter((k) => !allowed.has(k));
  if (unknown.length > 0) return { ok: false, error: `不認得的欄位：${unknown.join('、')}` };
  const patch: DraftPatch = {};

  if ('inspectedOn' in input) {
    const v = input.inspectedOn;
    if (v !== null && (typeof v !== 'string' || !isCalendarDate(v))) return { ok: false, error: '點交日期必須是 YYYY-MM-DD 的日期，或 null' };
    patch.inspectedOn = v as string | null;
  }

  if ('meters' in input) {
    if (!isRecord(input.meters)) return { ok: false, error: '度數必須是物件' };
    const meters: NonNullable<DraftPatch['meters']> = {};
    for (const key of Object.keys(input.meters)) {
      if (!(key in METER_LABELS)) return { ok: false, error: `不認得的度數：${key}` };
      const parsed = parseMeter(input.meters[key], METER_LABELS[key as keyof InspectionMeters]);
      if (!parsed.ok) return parsed;
      meters[key as keyof InspectionMeters] = parsed.value;
    }
    patch.meters = meters;
  }

  if ('rows' in input) {
    if (!Array.isArray(input.rows) || input.rows.length > MAX_EQUIPMENT_ROWS) return { ok: false, error: `設備列必須是陣列，最多 ${MAX_EQUIPMENT_ROWS} 列` };
    const seen = new Set<number>();
    const rows: NonNullable<DraftPatch['rows']> = [];
    for (const raw of input.rows) {
      if (!isRecord(raw) || !Number.isSafeInteger(raw.rowNo) || (raw.rowNo as number) < 0) return { ok: false, error: '設備列必須有非負整數的 rowNo' };
      const rowNo = raw.rowNo as number;
      if (seen.has(rowNo)) return { ok: false, error: `設備列 rowNo 重複：${rowNo}` };
      seen.add(rowNo);
      const extra = Object.keys(raw).filter((k) => !['rowNo', 'condition', 'note', 'currentMovableId'].includes(k));
      if (extra.length > 0) return { ok: false, error: `設備列只能改狀態、備註與現在的動產，不認得：${extra.join('、')}` };
      const row: NonNullable<DraftPatch['rows']>[number] = { rowNo };
      if ('condition' in raw) {
        if (typeof raw.condition !== 'string' || [...raw.condition.trim()].length > CONDITION_MAX_CHARS) return { ok: false, error: `設備列狀態必須是文字，最長 ${CONDITION_MAX_CHARS} 字` };
        row.condition = raw.condition.trim();
      }
      if ('note' in raw) {
        if (typeof raw.note !== 'string' || [...raw.note].length > ROW_NOTE_MAX_CHARS) return { ok: false, error: `設備列備註必須是文字，最長 ${ROW_NOTE_MAX_CHARS} 字` };
        row.note = raw.note.trim();
      }
      if ('currentMovableId' in raw) {
        if (raw.currentMovableId !== null && typeof raw.currentMovableId !== 'string') return { ok: false, error: '現在的動產必須是動產編號，或 null（不在這個租賃單位）' };
        row.currentMovableId = raw.currentMovableId;
      }
      rows.push(row);
    }
    patch.rows = rows;
  }

  if ('note' in input) {
    if (typeof input.note !== 'string' || [...input.note].length > RECORD_NOTE_MAX_CHARS) return { ok: false, error: `備註必須是文字，最長 ${RECORD_NOTE_MAX_CHARS} 字` };
    patch.note = input.note.trim();
  }
  return { ok: true, value: patch };
}

/** 把修改套到草稿上。rows 裡有不存在的 rowNo 時回 null（呼叫端回 400）。不改動輸入。現在的動產要查候選集合，由 repository 處理。 */
export function applyDraftPatch(record: Pick<InspectionRecord, 'inspectedOn' | 'meters' | 'rows' | 'note'>, patch: DraftPatch): Pick<InspectionRecord, 'inspectedOn' | 'meters' | 'rows' | 'note'> | null {
  const known = new Set(record.rows.map((r) => r.rowNo));
  if (patch.rows?.some((r) => !known.has(r.rowNo))) return null;
  const byRowNo = new Map((patch.rows ?? []).map((r) => [r.rowNo, r]));
  return {
    inspectedOn: patch.inspectedOn !== undefined ? patch.inspectedOn : record.inspectedOn,
    meters: { ...record.meters, ...patch.meters },
    rows: record.rows.map((row) => {
      const change = byRowNo.get(row.rowNo);
      return change ? { ...row, condition: change.condition ?? row.condition, note: change.note ?? row.note } : row;
    }),
    note: patch.note !== undefined ? patch.note : record.note,
  };
}

/** 被這次修改碰到的欄位名稱，給稽核事件用（不放內容）。 */
export function patchedFields(patch: DraftPatch): string[] {
  const fields: string[] = [];
  if (patch.inspectedOn !== undefined) fields.push('inspectedOn');
  for (const key of Object.keys(patch.meters ?? {})) fields.push(`meters.${key}`);
  if (patch.rows && patch.rows.length > 0) fields.push('rows');
  if (patch.note !== undefined) fields.push('note');
  return fields;
}

export type SubmitMissing = 'inspected_on' | 'electricity' | 'gas' | 'row_condition';

/**
 * 送出前必須填的欄位：點交日期、電表度數、瓦斯表度數、每一列設備的狀態。水表與照片選填。
 * 設備列是 0 列（合約沒有設備附件）時，不要求逐列狀態。
 */
export function missingForSubmit(record: Pick<InspectionRecord, 'inspectedOn' | 'meters' | 'rows'>): SubmitMissing[] {
  const missing: SubmitMissing[] = [];
  if (!record.inspectedOn) missing.push('inspected_on');
  if (record.meters.electricity === null) missing.push('electricity');
  if (record.meters.gas === null) missing.push('gas');
  if (record.rows.some((r) => r.condition.trim() === '')) missing.push('row_condition');
  return missing;
}

export const MISSING_MESSAGES: Record<SubmitMissing, string> = {
  inspected_on: '請填點交日期',
  electricity: '請填電表度數',
  gas: '請填瓦斯表度數',
  row_condition: '每一列設備都必須填狀態',
};

/** 轉成逐列對照的輸入（MIL-136 用 compareHandoverRecords 對照入住與退租）。 */
export function toComparableContent(record: Pick<InspectionRecord, 'meters' | 'rows'>): HandoverRecordContent {
  return {
    meters: { electricity: record.meters.electricity, gas: record.meters.gas, water: record.meters.water },
    rows: record.rows.map((r) => ({
      rowNo: r.rowNo,
      movableId: r.movableId,
      name: r.name,
      condition: r.condition,
      ...(r.note ? { note: r.note } : {}),
      ...(r.notInUnit ? { notInUnit: true } : {}),
    })),
  };
}

export interface SupplementInput {
  body: string;
  stance: 'note' | 'disagree';
}

export function parseSupplement(fields: { body?: unknown; stance?: unknown }, allowDisagree: boolean): ParseResult<SupplementInput> {
  if (typeof fields.body !== 'string') return { ok: false, error: '請填補充說明' };
  const body = fields.body.trim();
  if (body === '') return { ok: false, error: '請填補充說明' };
  if ([...body].length > SUPPLEMENT_MAX_CHARS) return { ok: false, error: `補充說明最長 ${SUPPLEMENT_MAX_CHARS} 字` };
  const stance = fields.stance ?? 'note';
  if (stance !== 'note' && stance !== 'disagree') return { ok: false, error: '立場只能是 note 或 disagree' };
  if (stance === 'disagree' && !allowDisagree) return { ok: false, error: '只有承租人能表示不同意' };
  return { ok: true, value: { body, stance } };
}

// --- 催告（MIL-136，條例第 12 條第 1 項）----------------------------------------------------------------

export const DEMAND_CONTENT_MAX_CHARS = 2000;

export interface DemandNoticeInput {
  noticedOn: string;
  deadlineOn: string;
  method: DemandMethod;
  content: string;
}

/**
 * 催告的輸入：催告日、所定期限、送達方式、內容。只收已知欄位。
 * 所定期限由出租方自己填，系統不給預設天數，也不判斷期限是否相當。
 * 與今天比較的規則（催告日不得晚於今天、所定期限必須在今天之後）用資料庫的日期，在 repository 與觸發器檢查。
 */
export function parseDemandNotice(input: unknown): ParseResult<DemandNoticeInput> {
  if (!isRecord(input)) return { ok: false, error: '請求本文必須是物件' };
  const unknown = Object.keys(input).filter((k) => !['noticedOn', 'deadlineOn', 'method', 'content'].includes(k));
  if (unknown.length > 0) return { ok: false, error: `不認得的欄位：${unknown.join('、')}` };
  const { noticedOn, deadlineOn, method, content } = input;
  if (typeof noticedOn !== 'string' || !isCalendarDate(noticedOn)) return { ok: false, error: '催告日必須是 YYYY-MM-DD 的日期' };
  if (typeof deadlineOn !== 'string' || !isCalendarDate(deadlineOn)) return { ok: false, error: '所定期限必須是 YYYY-MM-DD 的日期' };
  if (deadlineOn <= noticedOn) return { ok: false, error: '所定期限必須在催告日之後' };
  if (typeof method !== 'string' || !(DEMAND_METHODS as readonly string[]).includes(method)) {
    return { ok: false, error: `送達方式必須是：${DEMAND_METHODS.join('、')}` };
  }
  if (typeof content !== 'string' || content.trim() === '') return { ok: false, error: '請填催告內容' };
  const text = content.trim();
  if ([...text].length > DEMAND_CONTENT_MAX_CHARS) return { ok: false, error: `催告內容最長 ${DEMAND_CONTENT_MAX_CHARS} 字` };
  return { ok: true, value: { noticedOn, deadlineOn, method: method as DemandMethod, content: text } };
}
