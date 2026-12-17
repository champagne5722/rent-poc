// 入住點交草稿表單的狀態與驗證（MIL-135 畫面段）。純函式，沒有 I/O，也不依賴 React。
// 欄位規則與伺服器的 content.ts 一致。伺服器仍然是最後一道檢查，這裡只負責讓使用者早一點看到問題。

import {
  CONDITION_MAX_CHARS,
  isCalendarDate,
  METER_MAX,
  RECORD_NOTE_MAX_CHARS,
  ROW_NOTE_MAX_CHARS,
  type DraftPatch,
} from '@/lib/inspection-records/content';
import type { InspectionMeters, InspectionRecord } from '@/lib/inspection-records/types';

export interface DraftRowForm {
  rowNo: number;
  condition: string;
  note: string;
  /** 退租清點才有：現在的那一件，null 是不在這個租賃單位。 */
  currentMovableId?: string | null;
}

/** 表單裡每個欄位都是字串，方便直接綁輸入框。度數空字串代表沒填。 */
export interface DraftForm {
  inspectedOn: string;
  electricity: string;
  gas: string;
  water: string;
  rows: DraftRowForm[];
  note: string;
}

export type MeterKey = keyof InspectionMeters;
export const METER_KEYS: readonly MeterKey[] = ['electricity', 'gas', 'water'];

export type DraftErrors = {
  inspectedOn?: string;
  electricity?: string;
  gas?: string;
  water?: string;
  note?: string;
  /** 以 rowNo 為鍵。 */
  rows: Record<number, { condition?: string; note?: string }>;
};

const meterText = (value: number | null): string => (value === null ? '' : String(value));

export function formFromRecord(record: Pick<InspectionRecord, 'inspectedOn' | 'meters' | 'rows' | 'note'>): DraftForm {
  return {
    inspectedOn: record.inspectedOn ?? '',
    electricity: meterText(record.meters.electricity),
    gas: meterText(record.meters.gas),
    water: meterText(record.meters.water),
    rows: record.rows.map((r) => ({ rowNo: r.rowNo, condition: r.condition, note: r.note, ...(r.notInUnit === undefined ? {} : { currentMovableId: r.current?.movableId ?? null }) })),
    note: record.note,
  };
}

const METER_LABELS: Record<MeterKey, string> = { electricity: '電表', gas: '瓦斯表', water: '水表' };

/** 度數文字轉成數字。空字串是 null（沒填）。格式不對時回錯誤文字。 */
export function parseMeterText(text: string, key: MeterKey): { ok: true; value: number | null } | { ok: false; error: string } {
  const trimmed = text.trim();
  if (trimmed === '') return { ok: true, value: null };
  if (!/^\d+(\.\d+)?$/.test(trimmed)) return { ok: false, error: `${METER_LABELS[key]}度數必須是 0 以上的數字，例如 1234.5` };
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value > METER_MAX) return { ok: false, error: `${METER_LABELS[key]}度數不能超過 ${METER_MAX}` };
  if (Math.round(value * 1000) / 1000 !== value) return { ok: false, error: `${METER_LABELS[key]}度數最多到小數第三位` };
  return { ok: true, value };
}

const len = (text: string): number => [...text.trim()].length;

/** 格式與長度的檢查。空欄位不是錯誤，要不要必填由 submitErrors 決定。 */
export function validateDraft(form: DraftForm): DraftErrors {
  const errors: DraftErrors = { rows: {} };
  if (form.inspectedOn.trim() !== '' && !isCalendarDate(form.inspectedOn.trim())) {
    errors.inspectedOn = '點交日期必須是存在的日期，格式是 YYYY-MM-DD';
  }
  for (const key of METER_KEYS) {
    const parsed = parseMeterText(form[key], key);
    if (!parsed.ok) errors[key] = parsed.error;
  }
  if (len(form.note) > RECORD_NOTE_MAX_CHARS) errors.note = `整體備註最長 ${RECORD_NOTE_MAX_CHARS} 字，請刪減`;
  for (const row of form.rows) {
    const rowErrors: { condition?: string; note?: string } = {};
    if (len(row.condition) > CONDITION_MAX_CHARS) rowErrors.condition = `狀態最長 ${CONDITION_MAX_CHARS} 字，請刪減`;
    if (len(row.note) > ROW_NOTE_MAX_CHARS) rowErrors.note = `備註最長 ${ROW_NOTE_MAX_CHARS} 字，請刪減`;
    if (rowErrors.condition || rowErrors.note) errors.rows[row.rowNo] = rowErrors;
  }
  return errors;
}

export function hasErrors(errors: DraftErrors): boolean {
  return Object.keys(errors).some((key) => (key === 'rows' ? Object.keys(errors.rows).length > 0 : errors[key as keyof Omit<DraftErrors, 'rows'>] !== undefined));
}

/**
 * 送出前必須有的欄位：點交日期、電表度數、瓦斯表度數、每一列設備的狀態。水表與照片選填。
 * 與伺服器的 missingForSubmit 同一組規則。回傳含格式錯誤，所以有格式錯誤的欄位不會再重複顯示「請填」。
 */
export function submitErrors(form: DraftForm): DraftErrors {
  const errors = validateDraft(form);
  if (form.inspectedOn.trim() === '') errors.inspectedOn = '請填點交日期';
  if (form.electricity.trim() === '') errors.electricity = '請填電表度數';
  if (form.gas.trim() === '') errors.gas = '請填瓦斯表度數';
  for (const row of form.rows) {
    if (row.condition.trim() === '') errors.rows[row.rowNo] = { ...errors.rows[row.rowNo], condition: '請填這一列設備的狀態' };
  }
  return errors;
}

/** 錯誤摘要的文字清單，給畫面頂端的提示用。 */
export function errorSummary(errors: DraftErrors, rowNames: ReadonlyMap<number, string>): string[] {
  const lines: string[] = [];
  for (const key of ['inspectedOn', 'electricity', 'gas', 'water', 'note'] as const) {
    const text = errors[key];
    if (text) lines.push(text);
  }
  for (const [rowNo, rowErrors] of Object.entries(errors.rows)) {
    const name = rowNames.get(Number(rowNo)) ?? `第 ${Number(rowNo) + 1} 列`;
    if (rowErrors.condition) lines.push(`${name}：${rowErrors.condition}`);
    if (rowErrors.note) lines.push(`${name}：${rowErrors.note}`);
  }
  return lines;
}

/** 轉成 PATCH 的 body。度數文字必須已通過 validateDraft。空日期送 null。 */
export function toPatch(form: DraftForm): DraftPatch {
  const meters: NonNullable<DraftPatch['meters']> = {};
  for (const key of METER_KEYS) {
    const parsed = parseMeterText(form[key], key);
    meters[key] = parsed.ok ? parsed.value : null;
  }
  return {
    inspectedOn: form.inspectedOn.trim() === '' ? null : form.inspectedOn.trim(),
    meters,
    rows: form.rows.map((r) => ({ rowNo: r.rowNo, condition: r.condition.trim(), note: r.note.trim(), ...(r.currentMovableId === undefined ? {} : { currentMovableId: r.currentMovableId }) })),
    note: form.note.trim(),
  };
}

/** 表單內容與伺服器上的草稿是否不同。比較時去掉前後空白，與伺服器存的一致。 */
export function isDirty(form: DraftForm, record: Pick<InspectionRecord, 'inspectedOn' | 'meters' | 'rows' | 'note'>): boolean {
  const saved = formFromRecord(record);
  const norm = (f: DraftForm) =>
    JSON.stringify({
      d: f.inspectedOn.trim(),
      e: f.electricity.trim(),
      g: f.gas.trim(),
      w: f.water.trim(),
      n: f.note.trim(),
      r: f.rows.map((r) => [r.rowNo, r.condition.trim(), r.note.trim(), r.currentMovableId ?? null]),
    });
  return norm(form) !== norm(saved);
}

/** 欄位的元素 ID。label、錯誤說明與錯誤摘要的連結共用。 */
export const fieldId = (scope: string, name: string): string => `${scope}-${name}`;
export const rowFieldId = (scope: string, rowNo: number, name: 'condition' | 'note'): string => `${scope}-row-${rowNo}-${name}`;
