// 審核台所有權部表單的狀態與驗證（MIL-223 畫面段）。純函式，沒有 I/O。
//
// 表單的欄位值都是字串（輸入框的內容）。送出前轉成 route 的 body，最後一關交給 roster.ts 的 validateRoster，
// 與資料庫是同一組規則。這裡多做的事是把錯誤對到欄位，讓畫面能在欄位下顯示並把焦點移過去。
// 分數全程用 BigInt 整數運算（reduceFraction、sumFractions），不用浮點數。

import {
  PRINTED_ON_MIN,
  REASON_OTHER_MAX,
  REGISTRATION_DATE_MIN,
  REGISTRATION_REASON_OTHER,
  ROSTER_HOLDER_MAX,
  ROSTER_MAX_ROWS,
  SHARE_DEN_MAX,
  compareFractions,
  holderMaskedAcceptable,
  isValidDateString,
  ONE,
  reasonOtherAcceptable,
  registrationReasonAllowed,
  sumFractions,
  taipeiToday,
  validateRoster,
  type Fraction,
  type OwnershipType,
  type RegistrationReason,
  type RosterErrorCode,
  type RosterInput,
} from './roster';
import { REGISTRATION_NOT_RECORDED } from './messages';

/** 表單的一列。key 是穩定的識別，新增與刪除列時 React 用它對應輸入框。 */
export interface RosterFormRow {
  key: number;
  /** 登記次序，4 位數字或空字串。 */
  seq: string;
  /** 謄本上已遮罩的姓名。 */
  holder: string;
  /** 應有部分的分子與分母，輸入框的內容。 */
  num: string;
  den: string;
  /** 申請人是這一列。 */
  applicant: boolean;
  /** 登記日期，YYYY-MM-DD 或空字串（MIL-237）。 */
  registeredOn: string;
  /** 原因發生日期，YYYY-MM-DD 或空字串。 */
  causeOn: string;
  /** 登記原因，選單的一項或空字串。 */
  reason: RegistrationReason | '';
  /** 登記原因是「其他」時的文字。其他原因時一律是空字串。 */
  reasonOther: string;
}

export interface RosterFormState {
  /** 謄本列印日期，YYYY-MM-DD。 */
  printedOn: string;
  /** 還沒選時是 null。 */
  type: OwnershipType | null;
  rows: RosterFormRow[];
  nextKey: number;
}

const emptyRow = (key: number): RosterFormRow => ({
  key,
  seq: '',
  holder: '',
  num: '',
  den: '',
  applicant: false,
  registeredOn: '',
  causeOn: '',
  reason: '',
  reasonOther: '',
});

export function initialRosterForm(): RosterFormState {
  return { printedOn: '', type: null, rows: [emptyRow(1)], nextKey: 2 };
}

/** 各類型的最少列數：單獨所有一列，共有兩列。 */
export function minRows(type: OwnershipType | null): number {
  return type === 'common' || type === 'joint' ? 2 : 1;
}

export function canAddRow(state: RosterFormState): boolean {
  return state.type !== 'sole' && state.rows.length < ROSTER_MAX_ROWS;
}

export function canRemoveRow(state: RosterFormState): boolean {
  return state.type !== 'sole' && state.rows.length > minRows(state.type);
}

export function setPrintedOn(state: RosterFormState, printedOn: string): RosterFormState {
  return { ...state, printedOn };
}

/**
 * 改類型。
 * 單獨所有：只留一列（申請人那一列，沒有就留第一列），申請人固定是這一列，應有部分清空。
 * 共有：列數不足兩列時補空白列。
 */
export function setType(state: RosterFormState, type: OwnershipType): RosterFormState {
  if (type === 'sole') {
    const keep = state.rows.find((r) => r.applicant) ?? state.rows[0];
    return { ...state, type, rows: [{ ...keep, num: '', den: '', applicant: true }] };
  }
  let { rows, nextKey } = state;
  while (rows.length < minRows(type)) {
    rows = [...rows, emptyRow(nextKey)];
    nextKey += 1;
  }
  return { ...state, type, rows, nextKey };
}

export function addRow(state: RosterFormState): RosterFormState {
  if (!canAddRow(state)) return state;
  return { ...state, rows: [...state.rows, emptyRow(state.nextKey)], nextKey: state.nextKey + 1 };
}

export function removeRow(state: RosterFormState, index: number): RosterFormState {
  if (!canRemoveRow(state) || index < 0 || index >= state.rows.length) return state;
  return { ...state, rows: state.rows.filter((_, i) => i !== index) };
}

export type RosterRowPatch = Partial<Pick<RosterFormRow, 'seq' | 'holder' | 'num' | 'den' | 'registeredOn' | 'causeOn' | 'reason' | 'reasonOther'>>;

/** 改一列的輸入。登記原因改成「其他」以外時，清掉原因文字，送出的內容才不會帶著不能填的文字。 */
export function updateRow(state: RosterFormState, index: number, patch: RosterRowPatch): RosterFormState {
  return {
    ...state,
    rows: state.rows.map((r, i) => {
      if (i !== index) return r;
      const next = { ...r, ...patch };
      return next.reason === REGISTRATION_REASON_OTHER ? next : { ...next, reasonOther: '' };
    }),
  };
}

/** 單選：標出申請人是哪一列。 */
export function setApplicant(state: RosterFormState, index: number): RosterFormState {
  return { ...state, rows: state.rows.map((r, i) => ({ ...r, applicant: i === index })) };
}

// ---------------------------------------------------------------------------
// 欄位識別（也是畫面上元素的 id）

export const ROSTER_FIELD = {
  printedOn: 'roster-printed-on',
  type: 'roster-type',
  rows: 'roster-rows',
  applicant: 'roster-applicant',
  sum: 'roster-sum',
  summary: 'roster-summary',
  seq: (i: number) => `roster-row-${i}-seq`,
  holder: (i: number) => `roster-row-${i}-holder`,
  num: (i: number) => `roster-row-${i}-num`,
  den: (i: number) => `roster-row-${i}-den`,
  registeredOn: (i: number) => `roster-row-${i}-registered-on`,
  causeOn: (i: number) => `roster-row-${i}-cause-on`,
  reason: (i: number) => `roster-row-${i}-reason`,
  reasonOther: (i: number) => `roster-row-${i}-reason-other`,
} as const;

/** 欄位識別對應到的錯誤。key 是 ROSTER_FIELD 的值。 */
export type RosterFieldErrors = Readonly<Record<string, string>>;

export interface RosterFormError {
  field: string;
  message: string;
}

// ---------------------------------------------------------------------------
// 分數顯示

const BIG_ONE = BigInt(1);

/** 例如 1/2。分母是 1 時寫「1」。 */
export function formatFraction(f: Fraction): string {
  return f.den === BIG_ONE ? String(f.num) : `${f.num}/${f.den}`;
}

/** 資料庫存的兩個整數轉成顯示。 */
export function formatShare(num: number, den: number): string {
  return `${num}/${den}`;
}

/** 登記日期或原因發生日期的顯示。沒有值是「未記錄」。 */
export function formatRegistrationDate(value: string | null | undefined): string {
  return value ? value : REGISTRATION_NOT_RECORDED;
}

/** 登記原因的顯示。選「其他」而且有文字時寫「其他（文字）」。沒有值是「未記錄」。 */
export function formatRegistrationReason(reason: RegistrationReason | null | undefined, other: string | null | undefined): string {
  if (!reason) return REGISTRATION_NOT_RECORDED;
  return reason === REGISTRATION_REASON_OTHER && other ? `${reason}（${other}）` : reason;
}

/** 一列有沒有任何一項登記資料（日期、原因）。畫面用來決定要不要顯示這一塊。 */
export function hasRegistrationData(row: {
  registered_on?: string | null;
  cause_occurred_on?: string | null;
  registration_reason?: RegistrationReason | null;
}): boolean {
  return Boolean(row.registered_on || row.cause_occurred_on || row.registration_reason);
}

/** 申請人那一列的登記日期、原因發生日期、登記原因有任何一項沒填時回 true。畫面顯示建議填寫的提示，不擋送出。 */
export function registrationHintVisible(state: RosterFormState, index: number): boolean {
  const row = state.rows[index];
  if (!row) return false;
  const isApplicant = state.type === 'sole' || row.applicant;
  return isApplicant && (row.registeredOn.trim() === '' || row.causeOn.trim() === '' || row.reason === '');
}

const INTEGER = /^[0-9]+$/;

/** 輸入框的文字轉成正整數。空字串或不是整數回 null。 */
function parsePositiveInt(text: string): number | null {
  const t = text.trim();
  if (!INTEGER.test(t) || t.length > 9) return null;
  const n = Number(t);
  return n >= 1 ? n : null;
}

type RowShare = { kind: 'blank' } | { kind: 'half' } | { kind: 'invalid' } | { kind: 'ok'; num: number; den: number };

function classifyShare(row: RosterFormRow): RowShare {
  const num = row.num.trim();
  const den = row.den.trim();
  if (num === '' && den === '') return { kind: 'blank' };
  if (num === '' || den === '') return { kind: 'half' };
  const n = parsePositiveInt(num);
  const d = parsePositiveInt(den);
  if (n === null || d === null || n > d || d > SHARE_DEN_MAX) return { kind: 'invalid' };
  return { kind: 'ok', num: n, den: d };
}

// ---------------------------------------------------------------------------
// 合計的即時顯示

export type RosterSumKind =
  /** 還沒選類型，或單獨所有：不顯示合計。 */
  | 'hidden'
  /** 每一列都留白：系統推定均等。 */
  | 'presumed'
  /** 有些列填了、有些沒填，或有格式不對的列：還算不出合計。 */
  | 'incomplete'
  | 'equal'
  | 'under'
  | 'over';

export interface RosterSumView {
  kind: RosterSumKind;
  /** 約分後的合計，例如 3/4。算不出時沒有。 */
  total?: string;
  /** 與 1 的差，例如 1/4。合計是 1 或算不出時沒有。 */
  gap?: string;
  message: string;
}

/** 目前各列的合計。用整數通分計算。 */
export function rosterSumView(state: RosterFormState): RosterSumView {
  if (state.type !== 'common' && state.type !== 'joint') return { kind: 'hidden', message: '' };
  const n = state.rows.length;
  const shares = state.rows.map(classifyShare);
  if (shares.every((s) => s.kind === 'blank')) {
    return { kind: 'presumed', message: `各列都沒有填應有部分，系統會推定 ${n} 人均等，每人各 1/${n}。` };
  }
  if (shares.some((s) => s.kind !== 'ok')) {
    return { kind: 'incomplete', message: '應有部分必須每一列都填成「分子／分母」的整數，才能算出合計。要由系統推定均等時，請把所有列都留白。' };
  }
  const total = sumFractions(shares.map((s) => ({ num: BigInt((s as { num: number }).num), den: BigInt((s as { den: number }).den) })));
  const text = formatFraction(total);
  const cmp = compareFractions(total, ONE);
  if (cmp === 0) return { kind: 'equal', total: text, message: '各列合計是 1。' };
  if (cmp < 0) {
    const gap = formatFraction(sumFractions([ONE, { num: -total.num, den: total.den }]));
    return { kind: 'under', total: text, gap, message: `各列合計是 ${text}，還差 ${gap}。合計必須等於 1，請修正各列的應有部分。` };
  }
  const gap = formatFraction(sumFractions([total, { num: -ONE.num, den: ONE.den }]));
  return { kind: 'over', total: text, gap, message: `各列合計是 ${text}，多出 ${gap}。合計必須等於 1，請修正各列的應有部分。` };
}

// ---------------------------------------------------------------------------
// 驗證

export type RosterFormResult = { ok: true; body: RosterInput } | { ok: false; errors: RosterFormError[] };

const HOLDER_MESSAGE = `只填謄本上遮罩後的姓名，不得含證號，也不得為空或超過 ${ROSTER_HOLDER_MAX} 字。`;
const REASON_OTHER_MESSAGE = `原因文字不得含證號，也不得超過 ${REASON_OTHER_MAX} 字。`;
const REGISTRATION_DATE_INVALID_MESSAGE = (label: string) => `${label}必須是有效的日期，格式是 YYYY-MM-DD，不得早於 ${REGISTRATION_DATE_MIN}。`;
const ISO_DATE = /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/;

/** 表單轉成 route 的 body。單獨所有不送應有部分，空白的登記次序送 null。 */
export function toRosterBody(state: RosterFormState): RosterInput {
  const sole = state.type === 'sole';
  return {
    printed_on: state.printedOn,
    ownership_type: state.type as OwnershipType,
    rows: state.rows.map((r) => {
      const share = sole ? ({ kind: 'blank' } as const) : classifyShare(r);
      const registeredOn = r.registeredOn.trim();
      const causeOn = r.causeOn.trim();
      const reasonOther = r.reasonOther.trim();
      // 沒填的項目不送。空字串會被伺服器拒絕。原因文字只有登記原因是「其他」時才送。
      return {
        registration_seq: r.seq.trim() === '' ? null : r.seq.trim(),
        holder_masked: r.holder,
        share_num: share.kind === 'ok' ? share.num : null,
        share_den: share.kind === 'ok' ? share.den : null,
        is_applicant: sole ? true : r.applicant,
        ...(registeredOn !== '' ? { registered_on: registeredOn } : {}),
        ...(causeOn !== '' ? { cause_occurred_on: causeOn } : {}),
        ...(r.reason !== '' ? { registration_reason: r.reason } : {}),
        ...(r.reason === REGISTRATION_REASON_OTHER && reasonOther !== '' ? { registration_reason_other: reasonOther } : {}),
      };
    }),
  };
}

/** 資料庫的錯誤碼對到畫面欄位。 */
function fieldForCode(code: RosterErrorCode | 'roster_required' | 'holder_masked_mismatch', rowIndex: number | undefined): string {
  const i = rowIndex ?? 0;
  switch (code) {
    case 'printed_on_invalid':
    case 'printed_on_future':
    case 'printed_on_too_old':
      return ROSTER_FIELD.printedOn;
    case 'ownership_type_invalid':
    case 'roster_required':
      return ROSTER_FIELD.type;
    case 'rows_count':
    case 'sole_rows':
    case 'multi_rows':
      return ROSTER_FIELD.rows;
    case 'holder_masked_invalid':
    case 'holder_masked_mismatch':
      return ROSTER_FIELD.holder(i);
    case 'registration_seq_invalid':
      return ROSTER_FIELD.seq(i);
    case 'registered_on_invalid':
    case 'registered_on_after_printed':
      return ROSTER_FIELD.registeredOn(i);
    case 'cause_on_invalid':
    case 'cause_on_after_registered':
    case 'cause_on_after_printed':
      return ROSTER_FIELD.causeOn(i);
    case 'registration_reason_invalid':
    case 'registration_reason_other_not_allowed':
      return ROSTER_FIELD.reason(i);
    case 'registration_reason_other_invalid':
      return ROSTER_FIELD.reasonOther(i);
    case 'share_incomplete':
    case 'share_invalid':
    case 'share_partial':
    case 'sole_share':
      return ROSTER_FIELD.num(i);
    case 'shares_sum':
      return ROSTER_FIELD.sum;
    case 'applicant_count':
    case 'applicant_flag_invalid':
      return ROSTER_FIELD.applicant;
    default:
      return ROSTER_FIELD.summary;
  }
}

/** route 回的 400（field 是 roster）轉成欄位錯誤。其他欄位的錯誤回 null。 */
export function rosterErrorFromApi(json: { error?: string; field?: string; code?: string; row_index?: number }): RosterFormError | null {
  if (json.field !== 'roster') return null;
  const message = json.error ?? '所有權部有誤，請修正後再送出。';
  return { field: fieldForCode((json.code ?? 'roster_invalid') as RosterErrorCode, json.row_index), message };
}

/**
 * 逐欄檢查表單，錯誤照畫面由上而下的順序排列（第一個就是要移過去的焦點）。
 * 逐欄檢查通過後，再交給 validateRoster 做最後一關，它抓到的錯誤對回欄位。
 */
export function validateRosterForm(state: RosterFormState, now: Date = new Date()): RosterFormResult {
  const errors: RosterFormError[] = [];
  const push = (field: string, message: string) => errors.push({ field, message });

  const printed = state.printedOn.trim();
  if (printed === '') push(ROSTER_FIELD.printedOn, '請填謄本的列印日期。');
  else if (!/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(printed) || Number.isNaN(Date.parse(printed))) push(ROSTER_FIELD.printedOn, '列印日期必須是有效的日期，格式是 YYYY-MM-DD。');
  else if (printed > taipeiToday(now)) push(ROSTER_FIELD.printedOn, '列印日期不得晚於今天。');
  else if (printed < PRINTED_ON_MIN) push(ROSTER_FIELD.printedOn, `列印日期不得早於 ${PRINTED_ON_MIN}。`);

  if (state.type === null) push(ROSTER_FIELD.type, '請選共有的類型。');

  const multi = state.type === 'common' || state.type === 'joint';
  const shares = state.rows.map(classifyShare);
  const filled = shares.filter((s) => s.kind !== 'blank').length;

  state.rows.forEach((row, i) => {
    if (!holderMaskedAcceptable(row.holder)) push(ROSTER_FIELD.holder(i), HOLDER_MESSAGE);
    if (row.seq.trim() !== '' && !/^[0-9]{4}$/.test(row.seq.trim())) push(ROSTER_FIELD.seq(i), '登記次序必須是 4 位數字，例如 0001。');
    checkRegistration(row, i, printed, push);
    if (multi) {
      const share = shares[i];
      if (share.kind === 'half') push(ROSTER_FIELD.num(i), '應有部分必須同時填分子與分母。');
      else if (share.kind === 'invalid') push(ROSTER_FIELD.num(i), `應有部分的分子與分母必須是正整數，分子不得大於分母，分母不得超過 ${SHARE_DEN_MAX}。`);
      else if (share.kind === 'blank' && filled > 0) push(ROSTER_FIELD.num(i), '其他列已填應有部分。這一列也必須填，或把所有列都留白。');
    }
  });

  if (state.type !== null && !state.rows.some((r) => r.applicant) && state.type !== 'sole') push(ROSTER_FIELD.applicant, '請標出申請人是哪一列。');

  if (multi && state.rows.length < 2) push(ROSTER_FIELD.rows, '分別共有與公同共有必須有兩列以上。');

  if (multi && !errors.some((e) => /^roster-row-\d+-num$/.test(e.field))) {
    const sum = rosterSumView(state);
    if (sum.kind === 'under' || sum.kind === 'over') push(ROSTER_FIELD.sum, sum.message);
  }

  if (errors.length > 0) return { ok: false, errors: sortByScreenOrder(errors) };

  const body = toRosterBody(state);
  const checked = validateRoster(body, now);
  if (!checked.ok) return { ok: false, errors: [{ field: fieldForCode(checked.code, checked.rowIndex), message: checked.message }] };
  return { ok: true, body: checked.input };
}

/**
 * 登記日期、原因發生日期、登記原因與原因文字的逐欄檢查（MIL-237）。三項都不是必填，沒填就不檢查。
 * 規則與 roster.ts 的 validateRoster 相同：登記日期不得晚於列印日期。原因發生日期不得晚於登記日期，沒填登記日期時不得晚於列印日期。
 * 列印日期還不是有效的日期時，不拿它比較，等列印日期改好再報。
 */
function checkRegistration(row: RosterFormRow, i: number, printed: string, push: (field: string, message: string) => void): void {
  const printedOk = ISO_DATE.test(printed);
  const registeredOn = row.registeredOn.trim();
  const causeOn = row.causeOn.trim();
  let registeredValid = false;
  if (registeredOn !== '') {
    if (!isValidDateString(registeredOn)) push(ROSTER_FIELD.registeredOn(i), REGISTRATION_DATE_INVALID_MESSAGE('登記日期'));
    else if (printedOk && registeredOn > printed) push(ROSTER_FIELD.registeredOn(i), '登記日期不得晚於列印日期。');
    else registeredValid = true;
  }
  if (causeOn !== '') {
    if (!isValidDateString(causeOn)) push(ROSTER_FIELD.causeOn(i), REGISTRATION_DATE_INVALID_MESSAGE('原因發生日期'));
    else if (registeredValid) {
      if (causeOn > registeredOn) push(ROSTER_FIELD.causeOn(i), '原因發生日期不得晚於登記日期。');
    } else if (printedOk && causeOn > printed) push(ROSTER_FIELD.causeOn(i), '原因發生日期不得晚於列印日期。');
  }
  if (row.reason !== '' && !registrationReasonAllowed(row.reason)) push(ROSTER_FIELD.reason(i), '登記原因必須是選單內的一項。');
  const other = row.reasonOther.trim();
  if (other !== '') {
    if (row.reason !== REGISTRATION_REASON_OTHER) push(ROSTER_FIELD.reason(i), `登記原因不是「${REGISTRATION_REASON_OTHER}」時，不能填原因文字。`);
    else if (!reasonOtherAcceptable(other)) push(ROSTER_FIELD.reasonOther(i), REASON_OTHER_MESSAGE);
  }
}

/** 畫面由上而下的順序：列印日期、類型、各列（次序、姓名、分子、分母、登記日期、原因發生日期、登記原因、原因文字）、申請人、列數、合計。 */
function sortByScreenOrder(errors: RosterFormError[]): RosterFormError[] {
  const rank = (field: string): number => {
    if (field === ROSTER_FIELD.printedOn) return 0;
    if (field === ROSTER_FIELD.type) return 1;
    const row = /^roster-row-(\d+)-(seq|holder|num|den|registered-on|cause-on|reason|reason-other)$/.exec(field);
    if (row) return 10 + Number(row[1]) * 10 + ['seq', 'holder', 'num', 'den', 'registered-on', 'cause-on', 'reason', 'reason-other'].indexOf(row[2]);
    if (field === ROSTER_FIELD.applicant) return 100_000;
    if (field === ROSTER_FIELD.rows) return 100_001;
    return 100_002;
  };
  return [...errors].sort((a, b) => rank(a.field) - rank(b.field));
}

/** 把錯誤清單轉成欄位對錯誤文字的查表。同一欄位只留第一則。 */
export function errorsByField(errors: readonly RosterFormError[]): RosterFieldErrors {
  const map: Record<string, string> = {};
  for (const e of errors) if (!(e.field in map)) map[e.field] = e.message;
  return map;
}

/**
 * 判定表單依兩項比對的結果顯示哪一塊。
 * 兩項都相符：填所有權部，登記名義人由申請人那一列帶入。任一項不符：不填所有權部，改填登記名義人。還沒判定完：兩塊都不顯示。
 */
export function decisionFieldVisibility(keyMatch: boolean | undefined, holderMatch: boolean | undefined): { roster: boolean; holderMasked: boolean } {
  const decided = keyMatch !== undefined && holderMatch !== undefined;
  const both = keyMatch === true && holderMatch === true;
  return { roster: both, holderMasked: decided && !both };
}
