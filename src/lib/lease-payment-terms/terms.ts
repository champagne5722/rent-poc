// 租金支付、費用與稅費（#1336）：租賃類契約共用的標籤、選項、送簽前的缺漏與存草稿的形狀檢查。
//
// 住宅租賃契約 v7（公告第四、六、七點）、包租契約書 v6（第三、五、六點）與轉租契約書 v5（第四、六、七點，#1316）用同一份：三份公告的差異寫在 PaymentTermsProfile，
// 條文的文字各照各的公告寫，不放這裡。欄位、選項、必填與擋下條件照 #1336 的欄位清單與「主控的判斷」。
// 每一項都沒有預設值：沒選過的不印成約定，送簽前列在「送簽前還差」。標籤同時是缺漏的 `field` 值。
// 只有純函式與常數，client 端也能引用。

import type { ContractType } from '../labels';
import { LEASE_FEE_ITEMS, LEASE_FEE_PAYERS, NOTARIZATION_FEE_PAYERS, type LeaseFeeItem, type LeasePaymentTerms } from '../types';

/**
 * 每期繳幾個月租金。假設：只做月繳（#1336 留言 2026-12-25，使用者還沒有回答）。契約印「每期應繳納 1 個月租金」，
 * 繳款時間只有「每月＿日」（沿用草稿的 payDay），不提供「每期」的選項，收租排程不變。使用者回答不同時，從這裡改起。
 */
export const RENT_MONTHS_PER_PERIOD = 1;

/** 三份公告不同的地方。條文的稱謂與措辭不在這裡。 */
export interface PaymentTermsProfile {
  /** 哪幾項費用有「其他」選項。 */
  feeOther: Readonly<Record<LeaseFeeItem, boolean>>;
  /** 電費由乙方負擔時，要不要選計費方式（度數計費或非度數計費）。 */
  electricityBilling: boolean;
  /** 同意辦理公證時，公證費以外有沒有公證代辦費（金額、負擔、其他說明）。 */
  notarizationAgentFee: boolean;
}

/** 住宅租賃公告第六點：電費沒有「其他」，由承租人負擔時選計費方式。 */
export const LEASE_PAYMENT_PROFILE: PaymentTermsProfile = {
  feeOther: { management: true, water: true, electricity: false, gas: true, internet: true },
  electricityBilling: true,
  notarizationAgentFee: false,
};

/** 住宅轉租公告第六、七點：五項費用和住宅租賃相同，公證另有公證代辦費（#1316）。 */
export const SUBLEASE_PAYMENT_PROFILE: PaymentTermsProfile = { ...LEASE_PAYMENT_PROFILE, notarizationAgentFee: true };

/** 住宅包租公告第五、六點：電費有「其他」，沒有計費方式；公證另有公證代辦費（#1316）。 */
export const MASTER_LEASE_PAYMENT_PROFILE: PaymentTermsProfile = {
  feeOther: { management: true, water: true, electricity: true, gas: true, internet: true },
  electricityBilling: false,
  notarizationAgentFee: true,
};

const PROFILES: Readonly<Partial<Record<ContractType, PaymentTermsProfile>>> = {
  lease: LEASE_PAYMENT_PROFILE,
  master_lease: MASTER_LEASE_PAYMENT_PROFILE,
  sublease: SUBLEASE_PAYMENT_PROFILE,
};

/**
 * 這種合約有沒有租金支付、費用與稅費的欄位，以及用哪一份公告的差異。只看類型，不看範本版本：
 * 包租 v5 以下、轉租 v4 以下的條文不用這些欄位，存草稿時也不收（lease-notice/agreed-terms.ts 的 usesAgreedTerms）。
 */
export function paymentTermsProfileOf(type: ContractType): PaymentTermsProfile | null {
  return PROFILES[type] ?? null;
}

/** 欄位與缺漏的名稱。`payDay` 是草稿最上層的每月付款日。 */
export const PAYMENT_TERM_LABELS = {
  payDay: '每月繳款日',
  rentPayment: '租金支付方式',
  rentPaymentOtherNote: '租金支付方式的說明',
  transferBank: '轉帳的金融機構',
  transferAccountName: '轉帳的戶名',
  transferAccount: '轉帳的帳號',
  managementFee: '管理費的負擔',
  managementFeeOtherNote: '管理費負擔的說明',
  managementFeeMonthly: '管理費：租賃住宅每月金額',
  parkingFeeMonthly: '管理費：停車位每月金額',
  waterFee: '水費的負擔',
  waterFeeOtherNote: '水費負擔的說明',
  electricityFee: '電費的負擔',
  electricityFeeOtherNote: '電費負擔的說明',
  electricityBilling: '電費的計費方式',
  gasFee: '瓦斯費的負擔',
  gasFeeOtherNote: '瓦斯費負擔的說明',
  internetFee: '網路費的負擔',
  internetFeeOtherNote: '網路費負擔的說明',
  otherFeesNote: '其他費用及其支付方式',
  notarizationFee: '公證費',
  notarizationFeePayer: '公證費的負擔',
  notarizationFeePayerOtherNote: '公證費負擔的說明',
  notarizationAgentFee: '公證代辦費',
  notarizationAgentFeePayer: '公證代辦費的負擔',
  notarizationAgentFeePayerOtherNote: '公證代辦費負擔的說明',
  otherTaxesNote: '其他稅費及其支付方式',
} as const satisfies Record<Exclude<keyof LeasePaymentTerms, 'transferAccountMasked' | 'transferAccountRevision'> | 'payDay', string>;

export const RENT_PAYMENT_OPTIONS = [
  { value: 'cash', label: '現金繳付' },
  { value: 'transfer', label: '轉帳繳付' },
  { value: 'other', label: '其他' },
] as const;

/** 費用負擔的選項。`party_a`、`party_b` 的標籤用住宅租賃的稱謂（出租人、承租人）；包租與轉租的簽約頁要用時，依合約類型換稱謂。 */
export const FEE_PAYER_OPTIONS = [
  { value: 'party_a', label: '由出租人負擔' },
  { value: 'party_b', label: '由承租人負擔' },
  { value: 'other', label: '其他' },
] as const;

export const ELECTRICITY_BILLING_OPTIONS = [
  { value: 'per_kwh', label: '以用電度數計費' },
  { value: 'per_period', label: '非以用電度數計費' },
] as const;

export const NOTARIZATION_FEE_PAYER_OPTIONS = [
  { value: 'party_a', label: '由出租人負擔' },
  { value: 'party_b', label: '由承租人負擔' },
  { value: 'split', label: '由雙方平均負擔' },
  { value: 'other', label: '其他' },
] as const;

/** 每項費用的負擔、說明的鍵。 */
export const FEE_KEYS: Readonly<Record<LeaseFeeItem, { payer: keyof LeasePaymentTerms; note: keyof LeasePaymentTerms }>> = {
  management: { payer: 'managementFee', note: 'managementFeeOtherNote' },
  water: { payer: 'waterFee', note: 'waterFeeOtherNote' },
  electricity: { payer: 'electricityFee', note: 'electricityFeeOtherNote' },
  gas: { payer: 'gasFee', note: 'gasFeeOtherNote' },
  internet: { payer: 'internetFee', note: 'internetFeeOtherNote' },
};

/** 「其他」說明、金融機構與戶名的字數上限。 */
export const PAYMENT_NOTE_MAX = 200;
/** 其他費用、其他稅費的字數上限。 */
export const PAYMENT_LONG_NOTE_MAX = 500;
/** 金額的上限（元）。 */
export const PAYMENT_AMOUNT_MAX = 100_000_000;

/** 每月繳款日：1 到 31 的整數才算約定。條文的勾選與送簽前檢查共用這一個判斷。 */
export const isValidPayDay = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 1 && v <= 31;

/** 由雙方約定之前的範本版本（住宅租賃 v6、包租 v5、轉租 v4 以下），建立草稿時預填的每月繳款日。升版時用它判斷使用者有沒有改過（#1492）。 */
export const PREFILLED_PAY_DAY = 5;

const nonEmpty = (v: unknown): boolean => typeof v === 'string' && v.trim() !== '';

export interface PaymentTermIssueInput {
  /** 每月付款日（草稿最上層的 payDay）。 */
  payDay: number | null;
  paymentTerms: LeasePaymentTerms | undefined;
  /** 雙方是否同意辦理公證（leaseTerms.notarization）。同意時才要填公證費與公證代辦費。 */
  notarized: boolean;
  /** 租賃標的有車位（登記標示的 `hasParking`）。三種合約都帶（#1317、#1492）。 */
  hasParking?: boolean;
}

/** 送簽前的缺漏，回傳標籤。順序照公告的點次：租金支付、費用、稅費。 */
export function paymentTermIssues({ payDay, paymentTerms, notarized, hasParking }: PaymentTermIssueInput, profile: PaymentTermsProfile): string[] {
  const t = paymentTerms ?? {};
  const L = PAYMENT_TERM_LABELS;
  const issues: string[] = [];
  if (!isValidPayDay(payDay)) issues.push(L.payDay);
  if (!t.rentPayment) issues.push(L.rentPayment);
  else if (t.rentPayment === 'transfer') {
    if (!nonEmpty(t.transferBank)) issues.push(L.transferBank);
    if (!nonEmpty(t.transferAccountName)) issues.push(L.transferAccountName);
    if (!nonEmpty(t.transferAccountMasked)) issues.push(L.transferAccount);
  } else if (t.rentPayment === 'other' && !nonEmpty(t.rentPaymentOtherNote)) issues.push(L.rentPaymentOtherNote);
  for (const item of LEASE_FEE_ITEMS) {
    const keys = FEE_KEYS[item];
    const payer = t[keys.payer];
    if (!payer) {
      issues.push(L[keys.payer as keyof typeof L]);
      continue;
    }
    if (payer === 'other' && !nonEmpty(t[keys.note])) issues.push(L[keys.note as keyof typeof L]);
    if (item === 'management' && payer === 'party_b' && t.managementFeeMonthly == null) issues.push(L.managementFeeMonthly);
    // 停車位每月金額（#1317）：填 0 算有填
    if (item === 'management' && payer === 'party_b' && hasParking === true && t.parkingFeeMonthly == null) issues.push(L.parkingFeeMonthly);
    if (item === 'electricity' && payer === 'party_b' && profile.electricityBilling && !t.electricityBilling) issues.push(L.electricityBilling);
  }
  if (notarized) {
    if (t.notarizationFee == null) issues.push(L.notarizationFee);
    if (!t.notarizationFeePayer) issues.push(L.notarizationFeePayer);
    else if (t.notarizationFeePayer === 'other' && !nonEmpty(t.notarizationFeePayerOtherNote)) issues.push(L.notarizationFeePayerOtherNote);
    if (profile.notarizationAgentFee) {
      if (t.notarizationAgentFee == null) issues.push(L.notarizationAgentFee);
      if (!t.notarizationAgentFeePayer) issues.push(L.notarizationAgentFeePayer);
      else if (t.notarizationAgentFeePayer === 'other' && !nonEmpty(t.notarizationAgentFeePayerOtherNote)) issues.push(L.notarizationAgentFeePayerOtherNote);
    }
  }
  return issues;
}

/** 帳號含「-」的總長度上限（0500 的 CHECK 同值）。 */
export const ACCOUNT_MAX_LENGTH = 30;

/** 帳號：數字與「-」，數字 4 到 20 碼，含「-」總長度最多 30 個字元。空白會先拿掉。 */
export function normalizeAccountNumber(value: string): string | null {
  const text = value.replace(/\s/g, '');
  if (!/^[0-9-]+$/.test(text)) return null;
  const digits = text.replace(/-/g, '').length;
  return digits >= 4 && digits <= 20 && text.length <= ACCOUNT_MAX_LENGTH ? text : null;
}

/**
 * 遮罩：數字 8 碼以上只留末四個數字，其他數字換成「*」；少於 8 碼時全部換成「*」（4 碼的帳號留末四碼等於明文）。
 * 「-」與字數不變，但字寬不同，PDF 的換行與頁碼可能和完整帳號不同：
 * 要算頁碼時用完整帳號（withPayeeAccount）。頁碼不同的實例在 contracts.assignment-pages.route.test.ts（#1567）。
 */
export function maskAccountNumber(account: string): string {
  let keep = account.replace(/\D/g, '').length >= 8 ? 4 : 0;
  return [...account]
    .reverse()
    .map((ch) => {
      if (!/[0-9]/.test(ch)) return ch;
      if (keep > 0) {
        keep -= 1;
        return ch;
      }
      return '*';
    })
    .reverse()
    .join('');
}

type ChoiceKey = 'rentPayment' | 'managementFee' | 'waterFee' | 'electricityFee' | 'gasFee' | 'internetFee' | 'electricityBilling' | 'notarizationFeePayer' | 'notarizationAgentFeePayer';
type AmountKey = 'managementFeeMonthly' | 'parkingFeeMonthly' | 'notarizationFee' | 'notarizationAgentFee';

function choicesOf(profile: PaymentTermsProfile): Readonly<Record<ChoiceKey, readonly string[]>> {
  const payers = (item: LeaseFeeItem) => (profile.feeOther[item] ? LEASE_FEE_PAYERS : LEASE_FEE_PAYERS.filter((p) => p !== 'other'));
  return {
    rentPayment: RENT_PAYMENT_OPTIONS.map((o) => o.value),
    managementFee: payers('management'),
    waterFee: payers('water'),
    electricityFee: payers('electricity'),
    gasFee: payers('gas'),
    internetFee: payers('internet'),
    electricityBilling: profile.electricityBilling ? ELECTRICITY_BILLING_OPTIONS.map((o) => o.value) : [],
    notarizationFeePayer: NOTARIZATION_FEE_PAYERS,
    notarizationAgentFeePayer: NOTARIZATION_FEE_PAYERS,
  };
}
const NOTE_KEYS = [
  'rentPaymentOtherNote',
  'transferBank',
  'transferAccountName',
  'managementFeeOtherNote',
  'waterFeeOtherNote',
  'electricityFeeOtherNote',
  'gasFeeOtherNote',
  'internetFeeOtherNote',
  'notarizationFeePayerOtherNote',
  'notarizationAgentFeePayerOtherNote',
] as const;
const LONG_NOTE_KEYS = ['otherFeesNote', 'otherTaxesNote'] as const;
const AMOUNT_KEYS: readonly AmountKey[] = ['managementFeeMonthly', 'parkingFeeMonthly', 'notarizationFee', 'notarizationAgentFee'];
/** 只有 `profile.notarizationAgentFee` 的合約才收的鍵。 */
const AGENT_FEE_KEYS = ['notarizationAgentFee', 'notarizationAgentFeePayer', 'notarizationAgentFeePayerOtherNote'] as const;
/** 伺服器寫的鍵：請求帶來也不報錯，由伺服器端蓋掉。 */
const SERVER_KEYS = ['transferAccountMasked', 'transferAccountRevision'] as const;

const has = <K extends string>(list: readonly K[], key: string): key is K => (list as readonly string[]).includes(key);

const UNKNOWN_KEY_ERROR = '租金支付、費用與稅費有不認得的欄位';

/** 帳號的格式說明，也是格式不對時的錯誤文字。 */
export const ACCOUNT_FORMAT_ERROR = `${PAYMENT_TERM_LABELS.transferAccount}只能有數字與「-」，數字 4 到 20 碼，含「-」最多 ${ACCOUNT_MAX_LENGTH} 個字元`;

/**
 * 存草稿（PUT /api/contracts/[id]）時 `paymentTerms` 的形狀檢查。只看形狀、選項與長度，選沒選完由送簽前的檢查擋。
 * 選項清空時是 null。帳號送 null 或空字串是刪掉帳號。回 null 是沒問題。
 */
export function paymentTermsInputError(value: unknown, profile: PaymentTermsProfile): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) return '租金支付、費用與稅費的格式有誤';
  const L = PAYMENT_TERM_LABELS;
  const choices = choicesOf(profile);
  for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
    if (v === null || v === undefined) continue;
    if (!profile.notarizationAgentFee && has(AGENT_FEE_KEYS, key)) return UNKNOWN_KEY_ERROR;
    if (Object.hasOwn(choices, key)) {
      if (typeof v !== 'string' || !choices[key as ChoiceKey].includes(v)) return `${L[key as ChoiceKey]}的選項有誤`;
    } else if (has(NOTE_KEYS, key)) {
      if (typeof v !== 'string' || v.length > PAYMENT_NOTE_MAX) return `${L[key]}最多 ${PAYMENT_NOTE_MAX} 字`;
    } else if (has(LONG_NOTE_KEYS, key)) {
      if (typeof v !== 'string' || v.length > PAYMENT_LONG_NOTE_MAX) return `${L[key]}最多 ${PAYMENT_LONG_NOTE_MAX} 字`;
    } else if (has(AMOUNT_KEYS, key)) {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > PAYMENT_AMOUNT_MAX) return `${L[key]}必須是 0 以上的整數`;
    } else if (key === 'transferAccount') {
      if (typeof v !== 'string') return ACCOUNT_FORMAT_ERROR;
      if (v.trim() !== '' && normalizeAccountNumber(v) === null) return ACCOUNT_FORMAT_ERROR;
    } else if (has(SERVER_KEYS, key)) {
      continue;
    } else {
      return UNKNOWN_KEY_ERROR;
    }
  }
  return null;
}
