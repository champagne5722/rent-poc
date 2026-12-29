import { amount, type Values } from './store';
import type { Check, Errors, FieldDef } from './ui';

// 對話框欄位的檢查：什麼算沒填、日期與金額怎麼看。規則照樣本，畫面在 components/asset-prototype/AskDialog.tsx。

/** 把 2027/2/10、20270210、2027年2月10日 都整理成 2027-02-10。看不懂或沒有這一天時回空字串。 */
export function toDate(text: string): string {
  const m = text
    .normalize('NFKC')
    .trim()
    .match(/^((?:19|20|21)\d\d)(?:[-/.年]\s*(\d{1,2})[-/.月]\s*(\d{1,2})日?|(\d\d)(\d\d))$/);
  if (!m) return '';
  const iso = `${m[1]}-${(m[2] ?? m[4]).padStart(2, '0')}-${(m[3] ?? m[5]).padStart(2, '0')}`;
  const day = new Date(`${iso}T00:00:00Z`);
  return !Number.isNaN(day.getTime()) && day.toISOString().startsWith(iso) ? iso : '';
}
const BAD_DATE = '日期看不懂，或沒有這一天。請照年-月-日填，例如 2027-02-10。';
const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[^@\s,;.]+$/;

export const shownFields = (fields: readonly FieldDef[], v: Values) => fields.filter((f) => !f.show || f.show(v));

/** 日期統一成年-月-日，去掉前後空格。 */
export const tidy = (fields: readonly FieldDef[], v: Values): Values => Object.fromEntries(Object.entries(v).map(([k, text]) => [k, fields.find((f) => f.id === k)?.kind === 'date' ? toDate(text) || text : text.trim()]));

/** 還有欄位沒填好時，只留兩邊都已經填了的那些檢查。 */
const pick = (found: Errors, own: Errors, v: Values): Errors => Object.fromEntries(Object.entries(found).filter(([k, m]) => m && !own[k] && (v[k] ?? '').trim()));

function ownError(f: FieldDef, text: string): string | undefined {
  if (!text) {
    if (f.optional) return undefined;
    if (f.missing) return f.missing;
    if (['select', 'radio', 'checks'].includes(f.kind)) return `還沒選${f.label}。`;
    return f.kind === 'file' ? `還沒放${f.label}。` : `還沒填${f.label.replace(/（元）$/, '')}。`;
  }
  if (f.kind === 'date' && !toDate(text)) return BAD_DATE;
  if (f.kind === 'email' && !EMAIL.test(text)) return 'Email 格式不對，要像 name@example.com。';
  if (f.kind === 'money' || f.kind === 'number') {
    const n = amount(text);
    if (!Number.isInteger(n) || n < 0 || (n === 0 && !f.zero)) return f.zero ? '請填數字，沒有就填 0。' : '請填大於 0 的整數。';
  }
  return undefined;
}

/** 看得到的欄位目前的錯誤。欄位自己沒問題時，才看欄位之間對不對。 */
export function errorsOf(fields: readonly FieldDef[], v: Values, check?: Check): Errors {
  const own: Errors = {};
  for (const f of shownFields(fields, v)) {
    const error = ownError(f, (v[f.id] ?? '').trim());
    if (error) own[f.id] = error;
  }
  const between = check ? check(tidy(fields, v)) : {};
  const found = Object.keys(own).length === 0 ? between : pick(between, own, v);
  return Object.fromEntries(Object.entries({ ...found, ...own }).filter(([, text]) => text));
}
