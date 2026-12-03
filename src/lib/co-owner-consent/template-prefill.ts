// 同意書範本 v2 的預填輸入（#535）。純函式，沒有 I/O。
// 共有人全名是個人資料：只放進預填的文件。這個檔的錯誤只回欄位名稱，不回輸入的值，也不寫日誌。

import { CONSENT_MATTERS, type ConsentMatter, type ConsentPrefillValues } from './template';

export interface PrefillConsentInput {
  /** 物件標示：門牌、建號（含分號）、租賃單位（整戶，或分租的房間名稱）。 */
  property: { address: string; buildingNo: string; rentalUnit: string };
  /** 同意的事項：租賃、委託管理、住宅包租。 */
  matter: ConsentMatter;
  /** 期間，日期是 YYYY-MM-DD。沒有寫的日期給 null。 */
  period: { start: string | null; end: string | null };
  /** 共有人全名與應有部分（例如 1/2）。 */
  coOwner: { fullName: string; share: string };
}

export type PrefillField =
  | 'property.address'
  | 'property.buildingNo'
  | 'property.rentalUnit'
  | 'matter'
  | 'period.start'
  | 'period.end'
  | 'coOwner.fullName'
  | 'coOwner.share';

/** 預填輸入有問題時丟出。只帶欄位名稱，不帶輸入的值，所以不會把共有人姓名帶進日誌。 */
export class ConsentPrefillError extends Error {
  readonly field: PrefillField;
  constructor(field: PrefillField) {
    super(`預填輸入不合格：${field}`);
    this.name = 'ConsentPrefillError';
    this.field = field;
  }
}

const MAX_LENGTH = {
  address: 100,
  buildingNo: 40,
  rentalUnit: 60,
  fullName: 40,
  share: 20,
} as const;

// 控制字元與換行會打亂版面，也可能夾帶隱藏內容。
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

function text(value: unknown, field: PrefillField, max: number): string {
  if (typeof value !== 'string') throw new ConsentPrefillError(field);
  const trimmed = value.trim();
  if (trimmed === '' || trimmed.length > max || CONTROL_CHARS.test(trimmed)) throw new ConsentPrefillError(field);
  return trimmed;
}

/** 把 YYYY-MM-DD 轉成「民國 115 年 12 月 4 日」。不用本地時區的 Date，避免時區位移。日期不存在或早於民國元年時回 null。 */
export function formatRocDate(iso: string): string | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!match) return null;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const probe = new Date(Date.UTC(year, month - 1, day));
  if (probe.getUTCFullYear() !== year || probe.getUTCMonth() !== month - 1 || probe.getUTCDate() !== day) return null;
  if (year <= 1911) return null;
  return `民國 ${year - 1911} 年 ${month} 月 ${day} 日`;
}

function date(value: unknown, field: PrefillField): string | null {
  if (value === null) return null;
  const formatted = typeof value === 'string' ? formatRocDate(value) : null;
  if (formatted === null) throw new ConsentPrefillError(field);
  return formatted;
}

/** 檢查預填輸入並轉成範本用的顯示值。第一個有問題的欄位丟 ConsentPrefillError。 */
export function normalizePrefill(input: PrefillConsentInput): ConsentPrefillValues {
  if (!(CONSENT_MATTERS as readonly unknown[]).includes(input.matter)) throw new ConsentPrefillError('matter');
  const periodStart = date(input.period.start, 'period.start');
  const periodEnd = date(input.period.end, 'period.end');
  if (input.period.start !== null && input.period.end !== null && input.period.start > input.period.end) throw new ConsentPrefillError('period.end');
  return {
    propertyAddress: text(input.property.address, 'property.address', MAX_LENGTH.address),
    buildingNo: text(input.property.buildingNo, 'property.buildingNo', MAX_LENGTH.buildingNo),
    rentalUnit: text(input.property.rentalUnit, 'property.rentalUnit', MAX_LENGTH.rentalUnit),
    matter: input.matter,
    periodStart,
    periodEnd,
    coOwnerName: text(input.coOwner.fullName, 'coOwner.fullName', MAX_LENGTH.fullName),
    coOwnerShare: text(input.coOwner.share, 'coOwner.share', MAX_LENGTH.share),
  };
}
