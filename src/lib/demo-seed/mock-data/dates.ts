// 日期以種子執行日 D 為基準（規格第 0 節第 3 點）。資料檔存規格的日期（D = 2026-12-17），
// 寫入時全部平移「實際執行日 − 2026-12-17」天。這裡是平移與天數運算，全部用 UTC，不受時區與夏令時間影響。

export type SpecDate = `${number}-${number}-${number}`;

export const SPEC_BASE_DATE: SpecDate = '2026-12-17';

const DAY_MS = 86_400_000;
const DATE_PATTERN = /^(\d{4})-(\d{2})-(\d{2})$/;

export function isSpecDate(value: unknown): value is SpecDate {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const ms = Date.parse(`${value}T00:00:00Z`);
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value;
}

export function toMs(date: SpecDate): number {
  if (!isSpecDate(date)) throw new Error(`不是有效的日期：${String(date)}`);
  return Date.parse(`${date}T00:00:00Z`);
}

export function fromMs(ms: number): SpecDate {
  return new Date(ms).toISOString().slice(0, 10) as SpecDate;
}

export function addDays(date: SpecDate, days: number): SpecDate {
  return fromMs(toMs(date) + days * DAY_MS);
}

/** to − from，單位是天。 */
export function daysBetween(from: SpecDate, to: SpecDate): number {
  return Math.round((toMs(to) - toMs(from)) / DAY_MS);
}

/** 實際執行日相對規格基準日的位移天數。 */
export function offsetForRunDate(runDate: SpecDate): number {
  return daysBetween(SPEC_BASE_DATE, runDate);
}

export function shiftDate(date: SpecDate, offsetDays: number): SpecDate {
  return addDays(date, offsetDays);
}

/**
 * 深度平移：把任意結構裡「整串剛好是 YYYY-MM-DD」的字串平移 offsetDays 天，其他值原樣保留。
 * 句子裡夾的日期不會被平移，所以資料檔的說明文字不得寫日期。
 */
export function shiftDeep<T>(value: T, offsetDays: number): T {
  if (typeof value === 'string') {
    return (isSpecDate(value) ? shiftDate(value, offsetDays) : value) as T;
  }
  if (Array.isArray(value)) return value.map((item) => shiftDeep(item, offsetDays)) as T;
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, shiftDeep(item, offsetDays)])) as T;
  }
  return value;
}
