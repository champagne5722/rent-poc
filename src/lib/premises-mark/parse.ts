import { PREMISES_MARK_ITEM_LABELS } from './missing';
import type {
  CarParkingKind,
  ParkingLevel,
  PremisesAccessoryBuilding,
  PremisesCarParking,
  PremisesCommonPart,
  PremisesMainFloor,
  PremisesMark,
  PremisesMotorcycleParking,
} from './types';

// 登記標示的形狀檢查（#1480，規格 #1478 第 4 點）。物件的寫入介面與契約草稿的 `premises` 經過同一個檢查。
// 只檢查形狀與範圍：文字長度上限、面積大於 0 而且最多兩位小數（登記面積記到小數兩位，#1492）、個數是 0 以上的整數、清單的列數上限、選項的值。
// 填沒填齊不在這裡擋（見 missing.ts）。不認得的鍵丟掉，包含清單的每一列與停車位的位置。
// 文字去掉前後空白，空字串與 null 視為沒填。

export const PREMISES_MARK_LIMITS = {
  /** 一般文字欄位的字數上限 */
  textMax: 50,
  /** 地號的字數上限。多筆地號寫在同一格，所以比一般文字長 */
  landLotNosMax: 500,
  /** 清單（主建物、附屬建物、共有部分）的列數上限 */
  listMax: 30,
  /** 面積的上限，平方公尺 */
  areaMax: 1_000_000,
  /** 停車位個數的上限 */
  spacesMax: 999,
} as const;

export type ParsePremisesMarkResult =
  | { ok: true; value: PremisesMark }
  | { ok: false; error: string; field: string; rowIndex?: number };

// 和「還差哪幾項」相同的項目沿用同一份標籤，只補那邊沒有的欄位
const LABELS: Record<string, string> = {
  ...PREMISES_MARK_ITEM_LABELS,
  mark: '登記標示',
  noDoorplate: '這間房子沒有門牌',
  landSubSection: '小段',
  accessoryBuildings: '附屬建物',
  commonParts: '共有部分',
  carSpaces: '汽車停車位',
  motorcycleSpaces: '機車停車位',
};

class Invalid extends Error {
  constructor(
    readonly field: string,
    message: string,
    readonly rowIndex?: number,
    /** 面積超過兩位小數：清單換成列的訊息時，要寫明是這個原因。 */
    readonly decimals = false,
  ) {
    super(message);
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const absent = (value: unknown) => value === undefined || value === null;

function text(field: string, value: unknown, max: number = PREMISES_MARK_LIMITS.textMax): string | undefined {
  if (absent(value)) return undefined;
  if (typeof value !== 'string') throw new Invalid(field, `${LABELS[field]}必須是文字`);
  const trimmed = value.trim();
  if (trimmed === '') return undefined;
  if ([...trimmed].length > max) throw new Invalid(field, `${LABELS[field]}不得超過 ${max} 字`);
  return trimmed;
}

/** 最多兩位小數。面積不替使用者四捨五入，超過時擋下（#1492）。 */
export const hasAtMostTwoDecimals = (value: number): boolean => Math.round(value * 100) / 100 === value;

/** 登記標示裡記面積的項目。 */
export type PremisesAreaItem = 'exclusiveArea' | 'mainFloors' | 'accessoryBuildings' | 'commonParts';

/**
 * 登記標示裡超過兩位小數的面積，清單寫明是第幾列（從 1 起）。給契約送簽前的檢查用（#1492）：
 * 寫入介面擋得到新存的值，擋不到規則加上之前就存著、之後帶進契約的值。
 */
export function overPreciseAreas(mark: PremisesMark): { key: PremisesAreaItem; label: string }[] {
  const found: { key: PremisesAreaItem; label: string }[] = [];
  if (mark.exclusiveArea !== undefined && !hasAtMostTwoDecimals(mark.exclusiveArea)) found.push({ key: 'exclusiveArea', label: LABELS.exclusiveArea });
  for (const key of ['mainFloors', 'accessoryBuildings', 'commonParts'] as const) {
    const rows = (mark[key] ?? []).flatMap((row, i) => (hasAtMostTwoDecimals(row.area) ? [] : [i + 1]));
    if (rows.length > 0) found.push({ key, label: `${LABELS[key]}第 ${rows.join('、')} 列` });
  }
  return found;
}

type ReadArea = (field: string, value: unknown) => number | undefined;

function area(field: string, value: unknown): number | undefined {
  if (absent(value)) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0 || value > PREMISES_MARK_LIMITS.areaMax) {
    throw new Invalid(field, `${LABELS[field]}必須是大於 0 的平方公尺數`);
  }
  return value;
}

function areaWithTwoDecimals(field: string, value: unknown): number | undefined {
  const v = area(field, value);
  if (v !== undefined && !hasAtMostTwoDecimals(v)) throw new Invalid(field, `${LABELS[field]}最多兩位小數`, undefined, true);
  return v;
}

function count(field: string, value: unknown): number | undefined {
  if (absent(value)) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value) || value < 0 || value > PREMISES_MARK_LIMITS.spacesMax) {
    throw new Invalid(field, `${LABELS[field]}必須是 0 以上的整數`);
  }
  return value;
}

function flag(field: string, value: unknown): boolean | undefined {
  if (absent(value)) return undefined;
  if (typeof value !== 'boolean') throw new Invalid(field, `${LABELS[field]}必須是是或否`);
  return value;
}

function choice<T extends string>(field: string, value: unknown, options: readonly T[]): T | undefined {
  if (absent(value)) return undefined;
  if (typeof value !== 'string' || !(options as readonly string[]).includes(value)) throw new Invalid(field, `${LABELS[field]}的選項不正確`);
  return value as T;
}

/** 清單的每一列必須每個欄位都填，錯誤帶列的位置（從 0 起）。 */
function list<T>(field: string, value: unknown, row: (r: Record<string, unknown>) => T | null): T[] | undefined {
  if (absent(value)) return undefined;
  if (!Array.isArray(value)) throw new Invalid(field, `${LABELS[field]}必須是清單`);
  if (value.length > PREMISES_MARK_LIMITS.listMax) throw new Invalid(field, `${LABELS[field]}不得超過 ${PREMISES_MARK_LIMITS.listMax} 列`);
  return value.map((r, i) => {
    try {
      const parsed = isRecord(r) ? row(r) : null;
      if (parsed === null) throw new Invalid(field, '');
      return parsed;
    } catch (error) {
      if (!(error instanceof Invalid)) throw error;
      const row = `${LABELS[field]}第 ${i + 1} 列的`;
      throw new Invalid(field, error.decimals ? `${row}面積最多兩位小數` : `${row}每個欄位都要填，面積必須大於 0`, i);
    }
  });
}

/** 一列的欄位全部有值才算這一列；用欄位名稱借用上面的檢查，錯誤由 list 換成這一列的訊息。 */
function complete<T extends object>(row: { [K in keyof T]: T[K] | undefined }): T | null {
  return Object.values(row).every((v) => v !== undefined) ? (row as T) : null;
}

const LEVELS: readonly ParkingLevel[] = ['above', 'below'];
const KINDS: readonly CarParkingKind[] = ['flat', 'mechanical'];

function place<T extends object>(field: string, value: unknown, read: (r: Record<string, unknown>) => { [K in keyof T]: T[K] | undefined }): T | undefined {
  if (absent(value)) return undefined;
  if (!isRecord(value)) throw new Invalid(field, `${LABELS[field]}的格式不正確`);
  return omitUndefined(read(value)) as T;
}

function omitUndefined<T extends object>(obj: T): T {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as T;
}

/**
 * 檢查一份登記標示的形狀與範圍。回傳去掉不認得的鍵與空值之後的內容。
 * `anyDecimals`：不限面積的小數位。只給更早範本版本（住宅租賃 v6 以下）的草稿存檔用，那些版本的存檔行為不變（#1492）。
 */
export function parsePremisesMark(input: unknown, { anyDecimals = false }: { anyDecimals?: boolean } = {}): ParsePremisesMarkResult {
  const readArea: ReadArea = anyDecimals ? area : areaWithTwoDecimals;
  if (!isRecord(input)) return { ok: false, field: 'mark', error: '登記標示的格式不正確' };
  try {
    const value: PremisesMark = omitUndefined({
      noDoorplate: flag('noDoorplate', input.noDoorplate),
      houseTaxNo: text('houseTaxNo', input.houseTaxNo),
      landSection: text('landSection', input.landSection),
      landSubSection: text('landSubSection', input.landSubSection),
      landLotNos: text('landLotNos', input.landLotNos, PREMISES_MARK_LIMITS.landLotNosMax),
      exclusiveArea: readArea('exclusiveArea', input.exclusiveArea),
      mainFloors: list<PremisesMainFloor>('mainFloors', input.mainFloors, (r) =>
        complete({ floor: text('mainFloors', r.floor), area: readArea('mainFloors', r.area) }),
      ),
      mainUse: text('mainUse', input.mainUse),
      accessoryBuildings: list<PremisesAccessoryBuilding>('accessoryBuildings', input.accessoryBuildings, (r) =>
        complete({ use: text('accessoryBuildings', r.use), area: readArea('accessoryBuildings', r.area) }),
      ),
      commonParts: list<PremisesCommonPart>('commonParts', input.commonParts, (r) =>
        complete({
          buildingNo: text('commonParts', r.buildingNo),
          rightsScope: text('commonParts', r.rightsScope),
          area: readArea('commonParts', r.area),
        }),
      ),
      hasParking: flag('hasParking', input.hasParking),
      carSpaces: count('carSpaces', input.carSpaces),
      motorcycleSpaces: count('motorcycleSpaces', input.motorcycleSpaces),
      carParking: place<PremisesCarParking>('carParking', input.carParking, (r) => ({
        level: choice('carParking', r.level, LEVELS),
        floor: text('carParking', r.floor),
        kind: choice('carParking', r.kind, KINDS),
        spaceNo: text('carParking', r.spaceNo),
      })),
      motorcycleParking: place<PremisesMotorcycleParking>('motorcycleParking', input.motorcycleParking, (r) => ({
        level: choice('motorcycleParking', r.level, LEVELS),
        floor: text('motorcycleParking', r.floor),
        spaceNo: text('motorcycleParking', r.spaceNo),
      })),
    });
    return { ok: true, value };
  } catch (error) {
    if (error instanceof Invalid) {
      return error.rowIndex === undefined
        ? { ok: false, field: error.field, error: error.message }
        : { ok: false, field: error.field, error: error.message, rowIndex: error.rowIndex };
    }
    throw error;
  }
}
