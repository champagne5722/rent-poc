// 委託租賃契約的表單值與合約欄位的轉換（#855）。和畫面分開，才能單獨測試。
// 表單值的形狀與合約欄位相同，差別只有：日期是 dayjs，沒有車位、不收押租金用開關表示。
// 登記資料（公司名稱、統一編號、經紀人的姓名與證書字號）不在表單裡，由伺服器依登錄資料寫入。

import dayjs, { type Dayjs } from 'dayjs';
import { mergeLettingDraft } from '@/lib/letting-mandate/draft';
import type { LettingPeriod } from '@/lib/letting-mandate/types';
import type { LettingMandateContractFields } from '@/lib/types';

const DATE_PATHS = [['termStart'], ['termEnd'], ['property', 'completedOn'], ['condition', 'tenancyEnd']] as const;

type Values = Record<string, unknown>;

function mapAt(values: Values, path: readonly string[], map: (value: unknown) => unknown): Values {
  const [head, ...rest] = path as [string, ...string[]];
  if (!(head in values)) return values;
  const current = values[head];
  if (rest.length === 0) return { ...values, [head]: map(current) };
  return current && typeof current === 'object' ? { ...values, [head]: mapAt(current as Values, rest, map) } : values;
}

const toPicker = (value: unknown): Dayjs | null => (typeof value === 'string' && value !== '' && dayjs(value).isValid() ? dayjs(value) : null);
const fromPicker = (value: unknown): string => (dayjs.isDayjs(value) ? value.format('YYYY-MM-DD') : '');

/** 期數與單位分成兩格。單位預設是月。 */
const periodValue = (period: LettingPeriod | null) => ({ count: period?.count ?? null, unit: period?.unit ?? 'month' });

export function lettingFormValuesOf(fields: LettingMandateContractFields): Values {
  const values: Values = {
    ...fields,
    hasParking: fields.parking !== null,
    hasKeyMoney: fields.keyMoney !== null,
    collectEvery: periodValue(fields.collectEvery),
    leaseTerm: periodValue(fields.leaseTerm),
    equipment: fields.equipment.map((e) => ({ name: e.name, quantity: e.quantity })),
  };
  return DATE_PATHS.reduce((acc, path) => mapAt(acc, path, toPicker), values);
}

export function mergeLettingFormValues(base: LettingMandateContractFields, values: Values): LettingMandateContractFields {
  const input: Values = DATE_PATHS.reduce((acc, path) => mapAt(acc, path, fromPicker), { ...values });
  if ('hasParking' in input) input.parking = input.hasParking ? (input.parking ?? {}) : null;
  if ('hasKeyMoney' in input) input.keyMoney = input.hasKeyMoney ? (input.keyMoney ?? {}) : null;
  return mergeLettingDraft(base, input);
}
