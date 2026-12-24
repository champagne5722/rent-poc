// 表單版型的欄位定義與規則（#1354、ADR-0119）。純函式，沒有 I/O，給整頁的表單（DashboardFormTemplate）與對話框的表單共用。
// 欄位以定義傳入：標籤、必填的訊息、格式、上下限、成對的欄位、選項與「換了這一欄要清掉哪幾欄」都寫在定義裡，換一頁表單只換定義。
// 檢查的時機照正式頁（antd Form 的 validateTrigger="onBlur"）：離開欄位時檢查那一欄，送出時檢查全部。

/** 表單的值。欄位的值一律是字串，空字串是沒填。送出前由呼叫端換成 API 要的形狀。 */
export type FormValues = Readonly<Record<string, string>>;

export interface FieldOption {
  value: string;
  label: string;
}

/** 固定的值，或依目前的值算出來（例如鄉鎮市區的選項跟著縣市）。 */
export type Dynamic<T> = T | ((values: FormValues) => T);

interface FieldBase {
  name: string;
  label: string;
  /** 欄位下方的一句提示。 */
  description?: Dynamic<string | undefined>;
  placeholder?: Dynamic<string | undefined>;
  disabled?: Dynamic<boolean>;
  /** 看不到的欄位不檢查、不顯示。 */
  hidden?: Dynamic<boolean>;
  /** 必填：沒填時的訊息。 */
  required?: string;
  /** 有填時檢查格式。 */
  pattern?: { regex: RegExp; message: string };
  /** 成對：另一格有填、這格沒填時擋下。 */
  pairedWith?: { name: string; message: string };
  /** 有填時再檢查和其他欄位的關係（例如押金不得超過二個月租金，#1468）。回錯誤訊息，沒有錯是 null。 */
  check?: (values: FormValues) => string | null;
  /** 標籤旁的標記，例如「待確認」（#1468）。 */
  badge?: string;
}

export type FieldDef =
  | (FieldBase & { kind: 'text'; inputMode?: 'numeric' | 'decimal' | 'text'; maxLength?: number; /** Email 與電話用對應的類型，行動裝置跳出對的鍵盤（frontend-guidance F3）。 */ type?: 'email' | 'tel'; autoComplete?: string })
  | (FieldBase & { kind: 'number'; min?: number; max?: number; step?: number })
  | (FieldBase & { kind: 'textarea'; rows?: number; maxLength?: number })
  | (FieldBase & { kind: 'date' })
  /** 單選（2 到 5 個選項）。 */
  | (FieldBase & { kind: 'radio'; options: Dynamic<readonly FieldOption[]> })
  /** 複選。值是選到的 value 用「,」接起來，沒選是空字串。 */
  | (FieldBase & { kind: 'checks'; options: Dynamic<readonly FieldOption[]> })
  | (FieldBase & {
      kind: 'select';
      options: Dynamic<readonly FieldOption[]>;
      /** 換了這一欄時清空的欄位（例如換縣市清掉鄉鎮市區）。 */
      clears?: readonly string[];
      /** 沒有選項時，選單裡的一句話。 */
      emptyText?: Dynamic<string | undefined>;
    });

/** 一組欄位。rows 的每一列是同一排的欄位（同一排的欄位寬度相等）。 */
export interface FormGroupDef {
  id: string;
  /** 小標題。只有一組時得不寫。 */
  title?: string;
  /** 小標題下的一句說明（例如固定印在契約上的條文）。 */
  description?: Dynamic<string | undefined>;
  rows: readonly (readonly FieldDef[])[];
}

export function resolve<T>(value: Dynamic<T>, values: FormValues): T {
  return typeof value === 'function' ? (value as (v: FormValues) => T)(values) : value;
}

const allFields = (groups: readonly FormGroupDef[]) => groups.flatMap((group) => group.rows.flat());

/** 畫面上看得到的欄位，照畫面上的順序。 */
export function visibleFields(groups: readonly FormGroupDef[], values: FormValues): FieldDef[] {
  return allFields(groups).filter((field) => !resolve(field.hidden ?? false, values));
}

const filled = (value: string | undefined) => (value ?? '').trim() !== '';

/** 一個欄位目前的錯誤；沒有錯誤或看不到時是 null。 */
export function fieldError(groups: readonly FormGroupDef[], name: string, values: FormValues): string | null {
  const field = visibleFields(groups, values).find((f) => f.name === name);
  if (!field) return null;
  const value = values[name];
  if (field.required && !filled(value)) return field.required;
  if (field.pattern && filled(value) && !field.pattern.regex.test(value!)) return field.pattern.message;
  if (field.pairedWith && !filled(value) && filled(values[field.pairedWith.name])) return field.pairedWith.message;
  if (field.check && filled(value)) return field.check(values);
  return null;
}

/** 送出時的檢查：所有看得到的欄位。 */
export function formErrors(groups: readonly FormGroupDef[], values: FormValues): Record<string, string> {
  const errors: Record<string, string> = {};
  for (const field of visibleFields(groups, values)) {
    const error = fieldError(groups, field.name, values);
    if (error) errors[field.name] = error;
  }
  return errors;
}

/** 第一個錯的欄位，照畫面上的順序。送出被擋下時焦點移到這一欄。 */
export function firstErrorName(groups: readonly FormGroupDef[], errors: Readonly<Record<string, string>>): string | null {
  return allFields(groups).find((field) => errors[field.name] !== undefined)?.name ?? null;
}

/** 複選欄位的值換成清單。 */
export const checkedValues = (value: string | undefined): string[] => (value ?? '').split(',').filter(Boolean);

/** 改一個欄位的值，並清掉定義裡寫的下層欄位。 */
export function changeValue(groups: readonly FormGroupDef[], values: FormValues, name: string, value: string): FormValues {
  const field = allFields(groups).find((f) => f.name === name);
  const next: Record<string, string> = { ...values, [name]: value };
  if (field?.kind === 'select' && values[name] !== value) for (const cleared of field.clears ?? []) next[cleared] = '';
  return next;
}

/** 離開欄位時的值：數字欄位收在上下限內，不是數字時清空（和正式頁的 antd InputNumber 相同）。其他欄位原樣。 */
export function blurValue(groups: readonly FormGroupDef[], name: string, value: string): string {
  const field = allFields(groups).find((f) => f.name === name);
  if (field?.kind !== 'number' || value.trim() === '') return field?.kind === 'number' ? '' : value;
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  const clamped = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, n));
  return String(clamped);
}

/** 和一開始的值不同：離開前要先確認。沒填與空字串視為相同。 */
export function isDirty(initial: FormValues, values: FormValues): boolean {
  const names = new Set([...Object.keys(initial), ...Object.keys(values)]);
  return [...names].some((name) => (initial[name] ?? '') !== (values[name] ?? ''));
}

/** 離開欄位時重新檢查：離開的那一欄，加上已經顯示錯誤的欄位（成對的欄位一起更新）。沒有錯了就清掉。 */
export function recheckErrors(groups: readonly FormGroupDef[], previous: Readonly<Record<string, string>>, name: string, values: FormValues): Record<string, string> {
  const out: Record<string, string> = { ...previous };
  for (const field of [name, ...Object.keys(previous)]) {
    const error = fieldError(groups, field, values);
    if (error) out[field] = error;
    else delete out[field];
  }
  return out;
}

/**
 * 送出的收尾。不論送出成功、失敗或拋出例外，結束時都呼叫 onSettle（例外時結果是 null），
 * 讓呼叫端恢復按鈕，不會因為例外而永遠停用。例外照樣往外拋。
 */
export async function settleSubmit<R>(run: () => Promise<R>, onSettle: (result: R | null) => void): Promise<void> {
  let result: R | null = null;
  try {
    result = await run();
  } finally {
    onSettle(result);
  }
}
