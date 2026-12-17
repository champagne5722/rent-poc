// 所有權部的驗證與分數運算（MIL-223，spec MIL-220）。純函式，沒有 I/O，前端與伺服器共用。
//
// 規則與資料庫的 registry.normalize_ownership_roster（migration 0072_ownership_rosters）逐項相同，兩邊的對照測試在 ownership-roster.test.ts。
// 分數全程用 BigInt 做整數運算（通分、約分），不用浮點數。MIL-226 的同意門檻也用這裡的 sumFractions 與 compareFractions。

/** 共有的類型：單獨所有、分別共有、公同共有。 */
export const OWNERSHIP_TYPES = ['sole', 'common', 'joint'] as const;
export type OwnershipType = (typeof OWNERSHIP_TYPES)[number];

export const OWNERSHIP_TYPE_LABELS: Readonly<Record<OwnershipType, string>> = {
  sole: '單獨所有',
  common: '分別共有',
  joint: '公同共有',
};

/** 一份所有權部最多幾列。 */
export const ROSTER_MAX_ROWS = 50;
/** 分母的上限：土地登記規則第 43 條，分母不超過六位數。 */
export const SHARE_DEN_MAX = 999_999;
/** 遮罩姓名的長度上限，與節點的 holder_masked 相同。 */
export const ROSTER_HOLDER_MAX = 40;
export const PRINTED_ON_MIN = '1900-01-01';
/** 登記日期與原因發生日期的下限，與列印日期相同。 */
export const REGISTRATION_DATE_MIN = PRINTED_ON_MIN;

/**
 * 登記原因的固定選單（MIL-237）。名稱逐字取自內政部「登記原因代碼」（data.gov.tw 資料集 106240，2026-11-26 版）：
 * 買賣（64）、贈與（65）、繼承（68）、分割繼承（BH）、拍賣（67）、交換（73）、信託（CU）、判決移轉（80）、第一次登記（02）。
 * 「其他」是平台自己加的，不在內政部的代碼表，用來接清單外的原因，文字另填（registration_reason_other）。
 * 資料庫的 registry.registration_reason_allowed 是同一份清單，兩邊的對照測試跑 REGISTRATION_REASON_CASES。
 */
export const REGISTRATION_REASONS = ['買賣', '贈與', '繼承', '分割繼承', '拍賣', '交換', '信託', '判決移轉', '第一次登記', '其他'] as const;
export type RegistrationReason = (typeof REGISTRATION_REASONS)[number];
/** 登記原因選「其他」時，才能填 registration_reason_other。 */
export const REGISTRATION_REASON_OTHER: RegistrationReason = '其他';
/** 「其他」文字的長度上限，與遮罩姓名相同。 */
export const REASON_OTHER_MAX = 40;

/** 營運者填的一列（資料庫與 API 用的 snake_case）。 */
export interface RosterRowInput {
  /** 登記次序，4 位數字。可空，不要求唯一。 */
  registration_seq: string | null;
  /** 謄本上已遮罩的姓名。 */
  holder_masked: string;
  /** 應有部分的分子與分母。兩者都空代表謄本沒寫（分別共有與公同共有推定均等）。 */
  share_num: number | null;
  share_den: number | null;
  /** 申請人是這一列。剛好一列為 true。 */
  is_applicant: boolean;
  /** 登記日期，YYYY-MM-DD。謄本上這一列的登記完成日期，不是送件日期（MIL-237）。可空，不得晚於列印日期。 */
  registered_on?: string | null;
  /** 原因發生日期，YYYY-MM-DD。訂定契約當時或該登記事項發生的日期（MIL-237）。可空，不得晚於登記日期。 */
  cause_occurred_on?: string | null;
  /** 登記原因，REGISTRATION_REASONS 之一（MIL-237）。可空。 */
  registration_reason?: RegistrationReason | null;
  /** 登記原因是「其他」時的文字。其他情況必須是空值。 */
  registration_reason_other?: string | null;
}

export interface RosterInput {
  /** 謄本列印日期，YYYY-MM-DD，不得晚於今天（臺北時間）。 */
  printed_on: string;
  ownership_type: OwnershipType;
  rows: RosterRowInput[];
}

/** 正規化後的一列：多了 row_no（從 1 起，照輸入的次序）與是否推定。 */
export interface NormalizedRosterRow {
  row_no: number;
  registration_seq: string | null;
  holder_masked: string;
  share_num: number;
  share_den: number;
  share_presumed: boolean;
  is_applicant: boolean;
  /** 沒填的是 null（MIL-237）。 */
  registered_on: string | null;
  cause_occurred_on: string | null;
  registration_reason: RegistrationReason | null;
  registration_reason_other: string | null;
}

export interface NormalizedRoster {
  printed_on: string;
  ownership_type: OwnershipType;
  rows: NormalizedRosterRow[];
}

/** 錯誤碼是給畫面對應欄位用的穩定字串。 */
export type RosterErrorCode =
  | 'roster_invalid'
  | 'printed_on_invalid'
  | 'printed_on_future'
  | 'printed_on_too_old'
  | 'ownership_type_invalid'
  | 'rows_count'
  | 'row_invalid'
  | 'holder_masked_invalid'
  | 'registration_seq_invalid'
  | 'share_incomplete'
  | 'share_invalid'
  | 'share_partial'
  | 'sole_rows'
  | 'sole_share'
  | 'multi_rows'
  | 'shares_sum'
  | 'applicant_flag_invalid'
  | 'applicant_count'
  | 'registered_on_invalid'
  | 'registered_on_after_printed'
  | 'cause_on_invalid'
  | 'cause_on_after_registered'
  | 'cause_on_after_printed'
  | 'registration_reason_invalid'
  | 'registration_reason_other_not_allowed'
  | 'registration_reason_other_invalid';

export interface RosterError {
  code: RosterErrorCode;
  message: string;
  /** 出錯的列（從 0 起，對應 rows 陣列）。不是某一列的錯誤時沒有。 */
  rowIndex?: number;
}

export type RosterResult = { ok: true; input: RosterInput; normalized: NormalizedRoster } | ({ ok: false } & RosterError);

// ---------------------------------------------------------------------------
// 分數

export interface Fraction {
  num: bigint;
  den: bigint;
}

// tsconfig 的 target 低於 ES2020，不能寫 0n 這種 BigInt 字面值，用 BigInt() 建立常數
const ZERO = BigInt(0);
const ONE_N = BigInt(1);

function gcd(a: bigint, b: bigint): bigint {
  let x = a < ZERO ? -a : a;
  let y = b < ZERO ? -b : b;
  while (y !== ZERO) [x, y] = [y, x % y];
  return x;
}

/** 約分。分母必須大於 0。 */
export function reduceFraction(f: Fraction): Fraction {
  const g = gcd(f.num, f.den);
  return g > ONE_N ? { num: f.num / g, den: f.den / g } : f;
}

/** 加總，結果約分。空陣列是 0/1。 */
export function sumFractions(fractions: readonly Fraction[]): Fraction {
  let total: Fraction = { num: ZERO, den: ONE_N };
  for (const f of fractions) total = reduceFraction({ num: total.num * f.den + f.num * total.den, den: total.den * f.den });
  return total;
}

/** 比較兩個分數（整數交叉相乘）。回傳 -1、0、1。 */
export function compareFractions(a: Fraction, b: Fraction): -1 | 0 | 1 {
  const left = a.num * b.den;
  const right = b.num * a.den;
  return left < right ? -1 : left > right ? 1 : 0;
}

export const ONE: Fraction = { num: ONE_N, den: ONE_N };

/** 各列合計是否剛好等於 1。 */
export function sumsToOne(fractions: readonly Fraction[]): boolean {
  return compareFractions(sumFractions(fractions), ONE) === 0;
}

// ---------------------------------------------------------------------------
// 驗證

// 與 forms.ts 的 ID_NUMBER_LIKE、資料庫的 holder_masked_acceptable 同一組規則。
const ID_NUMBER_LIKE = /[A-Za-z][12]\d{8}|\d{6,}/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

const fail = (code: RosterErrorCode, message: string, rowIndex?: number): { ok: false } & RosterError =>
  rowIndex === undefined ? { ok: false, code, message } : { ok: false, code, message, rowIndex };

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

/** 臺北時間的今天，YYYY-MM-DD。 */
export function taipeiToday(now: Date): string {
  return new Date(now.getTime() + 8 * 3_600_000).toISOString().slice(0, 10);
}

function isRealDate(value: string): boolean {
  const [y, m, d] = value.split('-').map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

/** 只去掉前後的半形空白，與資料庫的 btrim 相同（JS 的 trim 還會去掉全形空白，兩邊會不一致）。 */
const trimSpaces = (value: string): string => value.replace(/^ +| +$/g, '');

/** 遮罩姓名是否可收。與資料庫的 holder_masked_acceptable 相同。 */
export function holderMaskedAcceptable(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = trimSpaces(value);
  return trimmed !== '' && trimmed.length <= ROSTER_HOLDER_MAX && !CONTROL_CHARS.test(value) && !ID_NUMBER_LIKE.test(trimmed);
}

/** 「其他」的文字是否可收。與資料庫的 reason_other_acceptable 相同，規則同 holderMaskedAcceptable（MIL-237）。 */
export function reasonOtherAcceptable(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = trimSpaces(value);
  return trimmed !== '' && trimmed.length <= REASON_OTHER_MAX && !CONTROL_CHARS.test(value) && !ID_NUMBER_LIKE.test(trimmed);
}

/** 登記原因是否在固定選單內。逐字比對，不去空白。與資料庫的 registration_reason_allowed 相同。 */
export function registrationReasonAllowed(value: unknown): value is RegistrationReason {
  return typeof value === 'string' && (REGISTRATION_REASONS as readonly string[]).includes(value);
}

/** YYYY-MM-DD、是真的日期、不早於下限。 */
export function isValidDateString(value: unknown): value is string {
  return typeof value === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) && isRealDate(value) && value >= REGISTRATION_DATE_MIN;
}

const isAbsent = (value: unknown): boolean => value === undefined || value === null;

const isShareNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);

/**
 * 驗證並正規化營運者填的所有權部。規則（逐項與資料庫相同）：
 * 1. 列印日期是有效的 YYYY-MM-DD，不得晚於今天（臺北時間），不得早於 1900-01-01。
 * 2. 類型是單獨所有、分別共有、公同共有。列數 1 到 50。
 * 3. 每列的遮罩姓名不得含證號、不得為空、不得超過 40 字。登記次序是 4 位數字或空。
 * 4. 應有部分：分子、分母是正整數，分子不大於分母，分母不超過 999999，必須同時填。
 * 5. 單獨所有：一列，應有部分是 1/1（沒填由函式補，不算推定）。
 * 6. 分別共有與公同共有：兩列以上，各列都填或都不填。都不填時推定各 1/n。合計必須等於 1。
 * 7. 申請人剛好一列。
 * 8. 登記日期、原因發生日期、登記原因都可空（MIL-237）。日期是有效的 YYYY-MM-DD，不早於 1900-01-01。登記日期不得晚於列印日期，
 *    原因發生日期不得晚於登記日期（沒填登記日期時不得晚於列印日期）。登記原因必須在 REGISTRATION_REASONS 內。
 *    原因文字只有登記原因是「其他」時才能填，規則同遮罩姓名（40 字內、無控制字元、無證號）。
 * 列的次序就是 row_no。回傳的 input 是清理過的輸入（沒填的應有部分仍是 null），給 API 送資料庫用，
 * 資料庫會再驗證一次並自己推定。normalized 是資料庫會寫入的內容，畫面預覽用。
 */
export function validateRoster(raw: unknown, now: Date = new Date()): RosterResult {
  if (!isObject(raw)) return fail('roster_invalid', '所有權部必須是物件');

  const printedOn = raw.printed_on;
  if (typeof printedOn !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(printedOn)) return fail('printed_on_invalid', '列印日期必須是 YYYY-MM-DD');
  if (!isRealDate(printedOn)) return fail('printed_on_invalid', '列印日期必須是有效的日期');
  if (printedOn > taipeiToday(now)) return fail('printed_on_future', '列印日期不得晚於今天');
  if (printedOn < PRINTED_ON_MIN) return fail('printed_on_too_old', `列印日期不得早於 ${PRINTED_ON_MIN}`);

  const type = raw.ownership_type;
  if (typeof type !== 'string' || !(OWNERSHIP_TYPES as readonly string[]).includes(type)) {
    return fail('ownership_type_invalid', '共有的類型必須是單獨所有、分別共有或公同共有');
  }
  const ownershipType = type as OwnershipType;

  const rawRows = raw.rows;
  if (!Array.isArray(rawRows) || rawRows.length < 1 || rawRows.length > ROSTER_MAX_ROWS) {
    return fail('rows_count', `所有權部必須有 1 到 ${ROSTER_MAX_ROWS} 列`);
  }

  const rows: RosterRowInput[] = [];
  let withShare = 0;
  let applicants = 0;
  for (const [i, el] of rawRows.entries()) {
    const n = i + 1;
    if (!isObject(el)) return fail('row_invalid', `第 ${n} 列必須是物件`, i);

    if (!holderMaskedAcceptable(el.holder_masked)) {
      return fail('holder_masked_invalid', `第 ${n} 列的登記名義人只填謄本上遮罩後的姓名，不得含證號，也不得為空或超過 ${ROSTER_HOLDER_MAX} 字`, i);
    }
    const holder = trimSpaces(el.holder_masked);

    let seq: string | null = null;
    if (el.registration_seq !== undefined && el.registration_seq !== null) {
      if (typeof el.registration_seq !== 'string' || !/^[0-9]{4}$/.test(el.registration_seq)) {
        return fail('registration_seq_invalid', `第 ${n} 列的登記次序必須是 4 位數字`, i);
      }
      seq = el.registration_seq;
    }

    let num: number | null = null;
    let den: number | null = null;
    const hasNum = el.share_num !== undefined && el.share_num !== null;
    const hasDen = el.share_den !== undefined && el.share_den !== null;
    if (hasNum || hasDen) {
      if (!isShareNumber(el.share_num) || !isShareNumber(el.share_den)) {
        return fail('share_incomplete', `第 ${n} 列的應有部分必須同時填分子與分母，兩者都是整數`, i);
      }
      if (
        !Number.isInteger(el.share_num) ||
        !Number.isInteger(el.share_den) ||
        el.share_num < 1 ||
        el.share_den < 1 ||
        el.share_num > el.share_den ||
        el.share_den > SHARE_DEN_MAX
      ) {
        return fail('share_invalid', `第 ${n} 列的應有部分必須是正整數，分子不得大於分母，分母不得超過六位數`, i);
      }
      num = el.share_num;
      den = el.share_den;
      withShare += 1;
    }

    let applicant = false;
    if (el.is_applicant !== undefined && el.is_applicant !== null) {
      if (typeof el.is_applicant !== 'boolean') return fail('applicant_flag_invalid', `第 ${n} 列的申請人標記必須是布林值`, i);
      applicant = el.is_applicant;
    }
    if (applicant) applicants += 1;

    // 登記原因與兩個日期（MIL-237）。三項都可空：沒填就不送或送 null，空字串與空白不收。
    let reason: RegistrationReason | null = null;
    if (!isAbsent(el.registration_reason)) {
      if (!registrationReasonAllowed(el.registration_reason)) {
        return fail('registration_reason_invalid', `第 ${n} 列的登記原因必須是選單內的一項：${REGISTRATION_REASONS.join('、')}`, i);
      }
      reason = el.registration_reason;
    }
    let reasonOther: string | null = null;
    if (!isAbsent(el.registration_reason_other)) {
      if (reason !== REGISTRATION_REASON_OTHER) {
        return fail('registration_reason_other_not_allowed', `第 ${n} 列的登記原因不是「${REGISTRATION_REASON_OTHER}」，不能填原因文字`, i);
      }
      if (!reasonOtherAcceptable(el.registration_reason_other)) {
        return fail('registration_reason_other_invalid', `第 ${n} 列的原因文字不得含證號，也不得為空或超過 ${REASON_OTHER_MAX} 字`, i);
      }
      reasonOther = trimSpaces(el.registration_reason_other);
    }
    let registeredOn: string | null = null;
    if (!isAbsent(el.registered_on)) {
      if (!isValidDateString(el.registered_on)) {
        return fail('registered_on_invalid', `第 ${n} 列的登記日期必須是 ${REGISTRATION_DATE_MIN} 以後、YYYY-MM-DD 格式的有效日期`, i);
      }
      if (el.registered_on > printedOn) return fail('registered_on_after_printed', `第 ${n} 列的登記日期不得晚於列印日期`, i);
      registeredOn = el.registered_on;
    }
    let causeOn: string | null = null;
    if (!isAbsent(el.cause_occurred_on)) {
      if (!isValidDateString(el.cause_occurred_on)) {
        return fail('cause_on_invalid', `第 ${n} 列的原因發生日期必須是 ${REGISTRATION_DATE_MIN} 以後、YYYY-MM-DD 格式的有效日期`, i);
      }
      if (registeredOn !== null && el.cause_occurred_on > registeredOn) {
        return fail('cause_on_after_registered', `第 ${n} 列的原因發生日期不得晚於登記日期`, i);
      }
      if (el.cause_occurred_on > printedOn) return fail('cause_on_after_printed', `第 ${n} 列的原因發生日期不得晚於列印日期`, i);
      causeOn = el.cause_occurred_on;
    }

    // 清理後的輸入只帶有值的新鍵：舊的輸入形狀送出去的內容不變。資料庫缺鍵與 null 同義
    rows.push({
      registration_seq: seq,
      holder_masked: holder,
      share_num: num,
      share_den: den,
      is_applicant: applicant,
      ...(registeredOn !== null ? { registered_on: registeredOn } : {}),
      ...(causeOn !== null ? { cause_occurred_on: causeOn } : {}),
      ...(reason !== null ? { registration_reason: reason } : {}),
      ...(reasonOther !== null ? { registration_reason_other: reasonOther } : {}),
    });
  }

  if (applicants !== 1) return fail('applicant_count', '必須標出申請人是哪一列，而且只能標一列');

  const n = rows.length;
  let presumed = false;
  let shares: Array<[number, number]>;
  if (ownershipType === 'sole') {
    if (n !== 1) return fail('sole_rows', '單獨所有只能有一列');
    if (withShare === 1 && (rows[0].share_num !== 1 || rows[0].share_den !== 1)) {
      return fail('sole_share', '單獨所有的應有部分必須是 1/1。謄本不是全部所有時，請改選分別共有');
    }
    shares = [[1, 1]];
  } else {
    if (n < 2) return fail('multi_rows', '分別共有與公同共有必須有兩列以上');
    if (withShare !== 0 && withShare !== n) return fail('share_partial', '應有部分必須每一列都填，或全部不填（推定均等）');
    if (withShare === 0) {
      presumed = true;
      shares = rows.map(() => [1, n]);
    } else {
      shares = rows.map((r) => [r.share_num as number, r.share_den as number]);
    }
    if (!sumsToOne(shares.map(([a, b]) => ({ num: BigInt(a), den: BigInt(b) })))) {
      return fail('shares_sum', '各列應有部分合計必須等於 1');
    }
  }

  const normalized: NormalizedRoster = {
    printed_on: printedOn,
    ownership_type: ownershipType,
    rows: rows.map((r, i) => ({
      row_no: i + 1,
      registration_seq: r.registration_seq,
      holder_masked: r.holder_masked,
      share_num: shares[i][0],
      share_den: shares[i][1],
      share_presumed: presumed,
      is_applicant: r.is_applicant,
      registered_on: r.registered_on ?? null,
      cause_occurred_on: r.cause_occurred_on ?? null,
      registration_reason: r.registration_reason ?? null,
      registration_reason_other: r.registration_reason_other ?? null,
    })),
  };
  return { ok: true, input: { printed_on: printedOn, ownership_type: ownershipType, rows }, normalized };
}

/** 申請人那一列的遮罩姓名。登記名義人的單一來源。 */
export function applicantHolderMasked(roster: { rows: ReadonlyArray<{ holder_masked: string; is_applicant: boolean }> }): string {
  return roster.rows.find((r) => r.is_applicant)!.holder_masked;
}
