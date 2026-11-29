// 建約精靈第 ② 步，委託管理契約的表單值轉換（MIL-212 畫面段甲，範本 v3）。
// 全部是純函式：表單值與合約欄位的互轉、由委託管理項目推導委託範圍、送簽前缺漏的分組。
// 伺服器端只收白名單內的鍵（`applyManagementNoticeInput`），這裡用同一個函式組欄位，兩邊的形狀一致。

import dayjs from 'dayjs';
import { mergeManagementFields } from '@/lib/contract-types';
import { applyManagementNoticeInput, type ManagementNoticeInput } from '@/lib/management-notice-fields';
import { mandateScopesForItems, usesManagementNotice } from '@/lib/management-notice';
import { normalizeScopes, type MandateItem } from '@/lib/mandate-schedule';
import {
  MANAGEMENT_FEE_PAY_METHODS,
  MANAGEMENT_OPTIONAL_ITEM_CODES,
  type ManagementContractFields,
  type ManagementFeeMode,
  type ManagementFeePayMethod,
  type ManagementOptionalItemCode,
  type ManagementUnitMark,
} from '@/lib/types';

/** 一個租賃單位的表單值。使用者必須明選的欄位沒選時是 undefined，不用預設值代填。 */
export interface UnitFormValues {
  hasEncumbrance?: boolean | null;
  encumbranceKinds?: string;
  hasSeizure?: boolean | null;
  range?: 'whole' | 'part';
  rangeNote?: string;
}

/** 報酬、項目、催收與交付的表單值。 */
export interface TermsFormValues {
  feePeriodMonths?: number | null;
  feePayDay?: number | null;
  feePayMethods?: ManagementFeePayMethod[];
  feeBankName?: string;
  feeAccountName?: string;
  feeAccountNo?: string;
  feeOtherNote?: string;
  optionalItems?: ManagementOptionalItemCode[];
  dunningDays?: number | null;
  deliveryDays?: number | null;
  rentDeliveryNote?: string;
  depositDeliveryNote?: string;
  /** 雙方同意以契約記載的電子郵件信箱作為書面通知。沒勾是 false，不預先勾。 */
  noticeEmail?: boolean;
  /** 雙方同意以平台站內通知作為書面通知。 */
  noticePlatform?: boolean;
}

export interface ManagementFormValues {
  mandatorName?: string;
  mandatorEmail?: string;
  mandataryName?: string;
  mandataryEmail?: string;
  termStart?: dayjs.Dayjs | null;
  termEnd?: dayjs.Dayjs | null;
  feeMode?: ManagementFeeMode | null;
  feeValue?: number | null;
  mandatary?: { representative?: string; registeredAddress?: string; phone?: string };
  manager?: { mailingAddress?: string; phone?: string };
  /** 以委託標的清單的 propertyId 為鍵。 */
  units?: Record<string, UnitFormValues>;
  terms?: TermsFormValues;
  extra?: string;
}

const text = (value: string | null | undefined): string => value ?? '';
const num = (value: number | null | undefined): number | null => (typeof value === 'number' && Number.isFinite(value) ? value : null);

function unitFormValues(mark: ManagementUnitMark): UnitFormValues {
  return {
    hasEncumbrance: mark.hasEncumbrance ?? null,
    encumbranceKinds: mark.encumbranceKinds,
    hasSeizure: mark.hasSeizure ?? null,
    ...(mark.range ? { range: mark.range } : {}),
    rangeNote: mark.rangeNote,
  };
}

/** 載入草稿時填進第 ② 步表單的值。 */
export function managementFormValuesOf(fields: ManagementContractFields): ManagementFormValues {
  const terms = fields.managementTerms ?? {};
  const notice = terms.electronicNotice;
  return {
    mandatorName: fields.mandatorName,
    mandatorEmail: fields.mandatorEmail,
    mandataryName: fields.mandataryName,
    mandataryEmail: fields.mandataryEmail,
    termStart: fields.termStart ? dayjs(fields.termStart) : null,
    termEnd: fields.termEnd ? dayjs(fields.termEnd) : null,
    feeMode: fields.feeMode,
    feeValue: fields.feeValue,
    mandatary: {
      representative: fields.mandatary?.representative,
      registeredAddress: fields.mandatary?.registeredAddress,
      phone: fields.mandatary?.phone,
    },
    manager: { mailingAddress: fields.manager?.mailingAddress, phone: fields.manager?.phone },
    units: Object.fromEntries(Object.entries(fields.units ?? {}).map(([id, mark]) => [id, unitFormValues(mark)])),
    terms: {
      feePeriodMonths: terms.feePeriodMonths ?? null,
      feePayDay: terms.feePayDay ?? null,
      feePayMethods: terms.feePayMethods ?? [],
      feeBankName: terms.feeBankName,
      feeAccountName: terms.feeAccountName,
      feeAccountNo: terms.feeAccountNo,
      feeOtherNote: terms.feeOtherNote,
      optionalItems: terms.optionalItems ?? [],
      dunningDays: terms.dunningDays ?? null,
      deliveryDays: terms.deliveryDays ?? null,
      rentDeliveryNote: terms.rentDeliveryNote,
      depositDeliveryNote: terms.depositDeliveryNote,
      // 雙方都同意才算勾選。只有一方同意的舊資料顯示成沒勾，使用者要明選
      noticeEmail: !!(notice?.mandator?.email && notice?.mandatary?.email),
      noticePlatform: !!(notice?.mandator?.platform && notice?.mandatary?.platform),
    },
    extra: fields.extra,
  };
}

function unitInput(values: UnitFormValues): NonNullable<ManagementNoticeInput['units']>[string] {
  const hasEncumbrance = values.hasEncumbrance ?? null;
  return {
    hasEncumbrance,
    // 沒有他項權利時，種類沒有意義，清掉，避免條文與檢核看到舊值
    encumbranceKinds: hasEncumbrance === true ? text(values.encumbranceKinds) : '',
    hasSeizure: values.hasSeizure ?? null,
    ...(values.range ? { range: values.range } : {}),
    rangeNote: values.range === 'part' ? text(values.rangeNote) : '',
  };
}

function noticeInput(values: ManagementFormValues): ManagementNoticeInput {
  const terms = values.terms ?? {};
  const consent = { email: terms.noticeEmail === true, platform: terms.noticePlatform === true };
  return {
    mandatary: {
      representative: text(values.mandatary?.representative),
      registeredAddress: text(values.mandatary?.registeredAddress),
      phone: text(values.mandatary?.phone),
    },
    manager: { mailingAddress: text(values.manager?.mailingAddress), phone: text(values.manager?.phone) },
    units: Object.fromEntries(Object.entries(values.units ?? {}).map(([id, unit]) => [id, unitInput(unit)])),
    managementTerms: {
      feePeriodMonths: num(terms.feePeriodMonths),
      feePayDay: num(terms.feePayDay),
      feePayMethods: MANAGEMENT_FEE_PAY_METHODS.filter((m) => terms.feePayMethods?.includes(m)),
      feeBankName: text(terms.feeBankName),
      feeAccountName: text(terms.feeAccountName),
      feeAccountNo: text(terms.feeAccountNo),
      feeOtherNote: text(terms.feeOtherNote),
      optionalItems: MANAGEMENT_OPTIONAL_ITEM_CODES.filter((c) => terms.optionalItems?.includes(c)),
      dunningDays: num(terms.dunningDays),
      deliveryDays: num(terms.deliveryDays),
      rentDeliveryNote: text(terms.rentDeliveryNote),
      depositDeliveryNote: text(terms.depositDeliveryNote),
      // 兩個勾選是雙方共同的同意，兩邊寫同一個值
      electronicNotice: { mandator: consent, mandatary: { ...consent } },
    },
    extra: text(values.extra),
  };
}

/**
 * 把第 ② 步表單當下的值併回欄位快照。範本 v3 以下的草稿只併基本欄位，不寫 v3 的鍵。
 * 平台帶入的鍵與委託人填的資料不在表單裡，原樣留在底稿。
 */
export function mergeManagementFormValues(base: ManagementContractFields, values: ManagementFormValues): ManagementContractFields {
  const basic = mergeManagementFields(base, {
    mandatorName: values.mandatorName,
    mandatorEmail: values.mandatorEmail,
    mandataryName: values.mandataryName,
    mandataryEmail: values.mandataryEmail,
    termStart: values.termStart ? values.termStart.format('YYYY-MM-DD') : '',
    termEnd: values.termEnd ? values.termEnd.format('YYYY-MM-DD') : '',
    feeMode: values.feeMode,
    feeValue: values.feeValue,
  });
  return usesManagementNotice(basic) ? applyManagementNoticeInput(basic, noticeInput(values)) : basic;
}

/**
 * 委託標的清單每列的委託範圍，由委託管理項目的勾選推導：修繕與點交固定在，收租與押金管理依勾選。
 * 送簽前檢核要求每列範圍等於這個值，逐列手勾幾乎一定不一致，所以畫面不讓逐列勾。
 * 範本 v3 以下的草稿沒有項目勾選，清單原樣不動。
 */
export function mandateItemsForFields(fields: ManagementContractFields, items: readonly MandateItem[]): MandateItem[] {
  if (!usesManagementNotice(fields)) return [...items];
  const scopes = normalizeScopes(mandateScopesForItems(fields));
  return items.map((item) => ({ ...item, scopes: [...scopes] }));
}
