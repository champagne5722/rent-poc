// 委託租賃契約草稿的合併（#855）。請求的內容只收範本欄位，型別不對的值丟掉，平台帶入的欄位一律不收。純函式。

import type { LettingMandateContractFields } from '../types';
import type { LettingParking, LettingPeriod } from './types';

type Input = Record<string, unknown>;
const isRecord = (value: unknown): value is Input => typeof value === 'object' && value !== null && !Array.isArray(value);

const ENUMS = {
  paymentMethod: ['cash', 'bill', 'other'],
  subletting: ['allowed', 'not_allowed'],
  mandatorSubleasing: ['none', 'whole', 'part'],
  depositCollection: ['agreed', 'not_agreed'],
  advertising: ['agreed', 'not_agreed'],
  dispute: ['court', 'arbitration'],
} as const;
const TEXTS = ['termStart', 'termEnd', 'paymentNote', 'purpose', 'otherTerms', 'handoverItems'] as const;
const NUMBERS = ['rent', 'deposit', 'feeMonths', 'feeOnSigningPercent', 'feeOnDeliveryPercent', 'forfeitedDepositPercent'] as const;
/** 委託人的姓名與 Email 來自申請，受託人與經紀人的登錄資料來自平台，受託人的 Email 來自所選的當事人簽署人，都不在這裡。 */
const CONTACT_TEXTS = ['phone', 'mailingAddress', 'registeredAddress'] as const;

function text(input: Input, key: string, current: string): string {
  return typeof input[key] === 'string' ? (input[key] as string) : current;
}
function number(input: Input, key: string, current: number | null): number | null {
  if (!(key in input)) return current;
  const value = input[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}
function oneOf<T extends string>(input: Input, key: string, values: readonly T[], current: T | null): T | null {
  if (!(key in input)) return current;
  return values.includes(input[key] as T) ? (input[key] as T) : null;
}
function texts<T extends object>(base: T, input: unknown, keys: readonly (keyof T & string)[]): T {
  if (!isRecord(input)) return base;
  const next: T = { ...base };
  for (const key of keys) if (typeof input[key] === 'string') (next as Record<string, unknown>)[key] = input[key];
  return next;
}
function period(input: Input, key: string, current: LettingPeriod | null): LettingPeriod | null {
  if (!(key in input)) return current;
  const value = input[key];
  if (!isRecord(value) || (value.unit !== 'year' && value.unit !== 'month') || typeof value.count !== 'number' || !Number.isFinite(value.count)) return null;
  return { unit: value.unit, count: value.count };
}

const BLANK_PARKING: LettingParking = { position: null, access: null, accessLevel: '', kind: null, level: '', number: '' };
function parking(input: Input, current: LettingParking | null): LettingParking | null {
  if (!('parking' in input)) return current;
  const value = input.parking;
  if (!isRecord(value)) return null;
  const base = current ?? BLANK_PARKING;
  return {
    ...texts(base, value, ['accessLevel', 'level', 'number']),
    position: oneOf(value, 'position', ['above', 'surface', 'under'] as const, base.position),
    access: oneOf(value, 'access', ['ramp', 'lift'] as const, base.access),
    kind: oneOf(value, 'kind', ['flat', 'mechanical'] as const, base.kind),
  };
}

export function mergeLettingDraft(base: LettingMandateContractFields, input: Input): LettingMandateContractFields {
  const next: LettingMandateContractFields = { ...base };
  for (const key of TEXTS) next[key] = text(input, key, base[key]);
  for (const key of NUMBERS) next[key] = number(input, key, base[key]);
  next.paymentMethod = oneOf(input, 'paymentMethod', ENUMS.paymentMethod, base.paymentMethod);
  next.subletting = oneOf(input, 'subletting', ENUMS.subletting, base.subletting);
  next.mandatorSubleasing = oneOf(input, 'mandatorSubleasing', ENUMS.mandatorSubleasing, base.mandatorSubleasing);
  next.depositCollection = oneOf(input, 'depositCollection', ENUMS.depositCollection, base.depositCollection);
  next.advertising = oneOf(input, 'advertising', ENUMS.advertising, base.advertising);
  next.dispute = oneOf(input, 'dispute', ENUMS.dispute, base.dispute);
  if (typeof input.exclusive === 'boolean') next.exclusive = input.exclusive;
  next.collectEvery = period(input, 'collectEvery', base.collectEvery);
  next.leaseTerm = period(input, 'leaseTerm', base.leaseTerm);
  next.parking = parking(input, base.parking);

  next.mandatorContact = texts(base.mandatorContact, input.mandatorContact, CONTACT_TEXTS);
  next.mandatary = texts(base.mandatary, input.mandatary, [...CONTACT_TEXTS, 'representative']);
  next.broker = texts(base.broker, input.broker, CONTACT_TEXTS);
  next.property = texts(base.property, input.property, ['owners', 'address', 'completedOn', 'buildingNo', 'rightsScope', 'sharedBuildingNo', 'sharedRightsScope', 'encumbrance', 'occupancy', 'note']);
  if (isRecord(input.property)) {
    for (const key of ['mainArea', 'annexArea', 'sharedArea'] as const) next.property[key] = number(input.property, key, next.property[key]);
  }
  if (isRecord(input.use)) {
    next.use = {
      ...texts(base.use, input.use, ['floor', 'rooms', 'roomNo', 'parkingTime', 'other']),
      wholeHouse: typeof input.use.wholeHouse === 'boolean' ? input.use.wholeHouse : base.use.wholeHouse,
      parking: oneOf(input.use, 'parking', ['whole', 'part_time'] as const, base.use.parking),
    };
  }
  if (isRecord(input.condition)) {
    next.condition = {
      ...texts(base.condition, input.condition, ['tenantName', 'tenancyEnd', 'note']),
      kind: oneOf(input.condition, 'kind', ['owner_occupied', 'vacant', 'tenanted', 'other'] as const, base.condition.kind),
    };
  }
  if ('keyMoney' in input) {
    const value = input.keyMoney;
    next.keyMoney = isRecord(value)
      ? { amount: number(value, 'amount', base.keyMoney?.amount ?? null), extraRent: typeof value.extraRent === 'boolean' ? value.extraRent : null }
      : null;
  }
  if (Array.isArray(input.equipment)) {
    next.equipment = input.equipment.flatMap((row) =>
      isRecord(row) && typeof row.name === 'string' && row.name.trim() !== '' && typeof row.quantity === 'number' && row.quantity > 0 ? [{ name: row.name.trim(), quantity: Math.floor(row.quantity) }] : [],
    );
  }
  return next;
}
