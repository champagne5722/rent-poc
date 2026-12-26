import { describe, expect, it } from 'vitest';
import type { LeasePaymentTerms } from '../types';
import { FILLED_LEASE_PAYMENT_TERMS } from './fixtures';
import {
  LEASE_PAYMENT_PROFILE,
  MASTER_LEASE_PAYMENT_PROFILE,
  PAYMENT_TERM_LABELS as L,
  RENT_MONTHS_PER_PERIOD,
  SUBLEASE_PAYMENT_PROFILE,
  maskAccountNumber,
  normalizeAccountNumber,
  paymentTermIssues,
  paymentTermsInputError,
  paymentTermsProfileOf,
} from './terms';

// 租金支付、費用與稅費（#1336）：送簽前的缺漏與存草稿的形狀檢查。欄位、選項與必填照 #1336 的欄位清單與「主控的判斷」。

const issues = (terms: LeasePaymentTerms | undefined, opts: { payDay?: number | null; notarized?: boolean } = {}) =>
  paymentTermIssues({ payDay: opts.payDay === undefined ? 5 : opts.payDay, paymentTerms: terms, notarized: opts.notarized ?? false }, LEASE_PAYMENT_PROFILE);

describe('送簽前的缺漏', () => {
  it('全部沒選：列出繳款日、支付方式與五項費用，順序照公告的點次；其他費用與其他稅費不是必填', () => {
    expect(issues(undefined, { payDay: null })).toEqual([L.payDay, L.rentPayment, L.managementFee, L.waterFee, L.electricityFee, L.gasFee, L.internetFee]);
  });

  it('每月繳款日不是 1 到 31 的整數：列為缺漏（空字串、0、32、45、1.5、非數字）', () => {
    for (const bad of ['', 0, 32, 45, 1.5, -1, 'abc', Number.NaN]) {
      expect(issues(FILLED_LEASE_PAYMENT_TERMS, { payDay: bad as unknown as number })).toEqual([L.payDay]);
    }
    for (const good of [1, 15, 31]) expect(issues(FILLED_LEASE_PAYMENT_TERMS, { payDay: good })).toEqual([]);
  });

  it('全部選好時沒有缺漏', () => {
    expect(issues(FILLED_LEASE_PAYMENT_TERMS)).toEqual([]);
  });

  it('轉帳：金融機構、戶名、帳號逐項列出；帳號以伺服器寫的遮罩判斷有沒有存', () => {
    const transfer: LeasePaymentTerms = { ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'transfer', transferBank: '', transferAccountName: undefined, transferAccountMasked: undefined };
    expect(issues(transfer)).toEqual([L.transferBank, L.transferAccountName, L.transferAccount]);
    expect(issues({ ...transfer, transferBank: '測試銀行', transferAccountName: '王大明', transferAccountMasked: '******5678' })).toEqual([]);
  });

  it('現金不要求帳號；其他要寫說明', () => {
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'cash', transferBank: undefined })).toEqual([]);
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, rentPayment: 'other', rentPaymentOtherNote: ' ' })).toEqual([L.rentPaymentOtherNote]);
  });

  it('管理費由承租人負擔時要填租賃住宅每月金額；停車位要等車位欄位（#1337），先不要求', () => {
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b', managementFeeMonthly: null, parkingFeeMonthly: null })).toEqual([L.managementFeeMonthly]);
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b', managementFeeMonthly: 1500 })).toEqual([]);
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_a', managementFeeMonthly: null })).toEqual([]);
  });

  it('選「其他」的費用要寫說明', () => {
    const other: LeasePaymentTerms = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'other', waterFee: 'other', gasFee: 'other', internetFee: 'other', gasFeeOtherNote: '依瓦斯公司帳單平均分攤' };
    expect(issues(other)).toEqual([L.managementFeeOtherNote, L.waterFeeOtherNote, L.internetFeeOtherNote]);
  });

  it('電費由承租人負擔時要選計費方式，由出租人負擔時不要', () => {
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, electricityFee: 'party_b', electricityBilling: undefined })).toEqual([L.electricityBilling]);
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, electricityFee: 'party_a', electricityBilling: undefined })).toEqual([]);
  });

  it('雙方同意辦理公證時要填公證費與負擔方式，負擔方式選其他要寫說明；不辦理時都不要', () => {
    const base = { ...FILLED_LEASE_PAYMENT_TERMS, notarizationFee: undefined, notarizationFeePayer: undefined };
    expect(issues(base, { notarized: true })).toEqual([L.notarizationFee, L.notarizationFeePayer]);
    expect(issues({ ...base, notarizationFee: 0, notarizationFeePayer: 'other' }, { notarized: true })).toEqual([L.notarizationFeePayerOtherNote]);
    expect(issues(base, { notarized: false })).toEqual([]);
  });

  it('只做月繳：每期繳一個月租金，沒有「每期」的繳款時間', () => {
    expect(RENT_MONTHS_PER_PERIOD).toBe(1);
    expect(Object.keys(L)).not.toContain('rentMonthsPerPeriod');
  });
});

describe('三份公告的差異（#1316）', () => {
  it('住宅租賃、包租、轉租各有自己的差異；委託管理與委託租賃沒有這些欄位', () => {
    expect(paymentTermsProfileOf('lease')).toBe(LEASE_PAYMENT_PROFILE);
    expect(paymentTermsProfileOf('master_lease')).toBe(MASTER_LEASE_PAYMENT_PROFILE);
    expect(paymentTermsProfileOf('sublease')).toBe(SUBLEASE_PAYMENT_PROFILE);
    expect(paymentTermsProfileOf('management')).toBeNull();
    expect(paymentTermsProfileOf('letting_mandate')).toBeNull();
  });

  it('住宅租賃與轉租的電費沒有「其他」，包租有；包租的電費不用選計費方式', () => {
    const master = paymentTermIssues({ payDay: 5, paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, electricityFee: 'party_b', electricityBilling: undefined }, notarized: false }, MASTER_LEASE_PAYMENT_PROFILE);
    expect(master).toEqual([]);
    const sublease = paymentTermIssues({ payDay: 5, paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, electricityFee: 'party_b', electricityBilling: undefined }, notarized: false }, SUBLEASE_PAYMENT_PROFILE);
    expect(sublease).toEqual([L.electricityBilling]);
    for (const profile of [LEASE_PAYMENT_PROFILE, SUBLEASE_PAYMENT_PROFILE]) expect(paymentTermsInputError({ electricityFee: 'other' }, profile)).toBe(`${L.electricityFee}的選項有誤`);
    expect(paymentTermsInputError({ electricityFee: 'other', electricityFeeOtherNote: '依電表' }, MASTER_LEASE_PAYMENT_PROFILE)).toBeNull();
    expect(paymentTermsInputError({ electricityBilling: 'per_kwh' }, MASTER_LEASE_PAYMENT_PROFILE)).toBe(`${L.electricityBilling}的選項有誤`);
  });

  it.each([
    ['包租', MASTER_LEASE_PAYMENT_PROFILE],
    ['轉租', SUBLEASE_PAYMENT_PROFILE],
  ])('%s同意辦理公證時，公證費與公證代辦費的金額與負擔都要填，選其他要寫說明；不辦理時都不要', (_name, profile) => {
    const check = (terms: LeasePaymentTerms, notarized: boolean) => paymentTermIssues({ payDay: 5, paymentTerms: { ...FILLED_LEASE_PAYMENT_TERMS, ...terms }, notarized }, profile);
    expect(check({}, true)).toEqual([L.notarizationFee, L.notarizationFeePayer, L.notarizationAgentFee, L.notarizationAgentFeePayer]);
    expect(check({ notarizationFee: 3000, notarizationFeePayer: 'split', notarizationAgentFee: 0, notarizationAgentFeePayer: 'other' }, true)).toEqual([L.notarizationAgentFeePayerOtherNote]);
    expect(check({ notarizationFee: 3000, notarizationFeePayer: 'split', notarizationAgentFee: 0, notarizationAgentFeePayer: 'party_b' }, true)).toEqual([]);
    expect(check({}, false)).toEqual([]);
  });

  it('公證代辦費只有包租與轉租收：形狀檢查照同一套規則；住宅租賃是不認得的欄位，送簽前也不列', () => {
    const agent = { notarizationAgentFee: 1000, notarizationAgentFeePayer: 'other', notarizationAgentFeePayerOtherNote: '各付一半的郵資' };
    for (const profile of [MASTER_LEASE_PAYMENT_PROFILE, SUBLEASE_PAYMENT_PROFILE]) {
      expect(paymentTermsInputError(agent, profile)).toBeNull();
      expect(paymentTermsInputError({ notarizationAgentFee: -1 }, profile)).toBe(`${L.notarizationAgentFee}必須是 0 以上的整數`);
      expect(paymentTermsInputError({ notarizationAgentFeePayer: 'party_c' }, profile)).toBe(`${L.notarizationAgentFeePayer}的選項有誤`);
      expect(paymentTermsInputError({ notarizationAgentFeePayerOtherNote: '字'.repeat(201) }, profile)).toBe(`${L.notarizationAgentFeePayerOtherNote}最多 200 字`);
    }
    for (const [key, value] of Object.entries(agent)) expect(paymentTermsInputError({ [key]: value }, LEASE_PAYMENT_PROFILE), key).toBe('租金支付、費用與稅費有不認得的欄位');
    expect(issues({ ...FILLED_LEASE_PAYMENT_TERMS, notarizationFee: 3000, notarizationFeePayer: 'split' }, { notarized: true })).toEqual([]);
  });
});

describe('存草稿的形狀檢查', () => {
  it('沒帶、null 與選好的值都沒問題', () => {
    expect(paymentTermsInputError(undefined, LEASE_PAYMENT_PROFILE)).toBeNull();
    expect(paymentTermsInputError(null, LEASE_PAYMENT_PROFILE)).toBeNull();
    expect(paymentTermsInputError({ ...FILLED_LEASE_PAYMENT_TERMS, transferAccount: '012-345-678901', managementFee: null }, LEASE_PAYMENT_PROFILE)).toBeNull();
  });

  it('伺服器寫的遮罩與版本號帶回來也不報錯（讀回的整包直接送回）', () => {
    expect(paymentTermsInputError({ transferAccountMasked: '**78', transferAccountRevision: 'x' }, LEASE_PAYMENT_PROFILE)).toBeNull();
  });

  it.each([
    ['不是物件', [], '租金支付、費用與稅費的格式有誤'],
    ['選項不認得', { rentPayment: 'cheque' }, `${L.rentPayment}的選項有誤`],
    ['公證費負擔方式不認得', { notarizationFeePayer: 'party_c' }, `${L.notarizationFeePayer}的選項有誤`],
    ['金額是負數', { managementFeeMonthly: -1 }, `${L.managementFeeMonthly}必須是 0 以上的整數`],
    ['金額有小數', { notarizationFee: 1.5 }, `${L.notarizationFee}必須是 0 以上的整數`],
    ['說明太長', { waterFeeOtherNote: '字'.repeat(201) }, `${L.waterFeeOtherNote}最多 200 字`],
    ['其他費用太長', { otherFeesNote: '字'.repeat(501) }, `${L.otherFeesNote}最多 500 字`],
    ['帳號有英文字', { transferAccount: '12AB5678' }, `${L.transferAccount}只能有數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元`],
    ['帳號太短', { transferAccount: '123' }, `${L.transferAccount}只能有數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元`],
    ['帳號含「-」超過 30 個字元', { transferAccount: `${'1'.repeat(9)}${'-1'.repeat(11)}` }, `${L.transferAccount}只能有數字與「-」，數字 4 到 20 碼，含「-」最多 30 個字元`],
    ['不認得的欄位', { constructor: 'x' }, '租金支付、費用與稅費有不認得的欄位'],
  ])('%s', (_name, value, error) => {
    expect(paymentTermsInputError(value, LEASE_PAYMENT_PROFILE)).toBe(error);
  });
});

describe('帳號的格式與遮罩', () => {
  it('帳號：數字 4 到 20 碼，含「-」總長度最多 30 個字元', () => {
    expect(normalizeAccountNumber('1234')).toBe('1234');
    expect(normalizeAccountNumber('1'.repeat(20))).toBe('1'.repeat(20));
    expect(normalizeAccountNumber('123')).toBeNull();
    expect(normalizeAccountNumber('1'.repeat(21))).toBeNull();
    // 20 碼數字加 11 個「-」共 31 個字元
    expect(normalizeAccountNumber(`${'1'.repeat(9)}${'-1'.repeat(11)}`)).toBeNull();
    expect(normalizeAccountNumber(`${'1'.repeat(10)}${'-1'.repeat(10)}`)).not.toBeNull();
  });

  it('遮罩：數字少於 8 碼時全部換成「*」，8 碼以上保留末四碼，「-」與長度不變', () => {
    expect(maskAccountNumber('1234')).toBe('****');
    expect(maskAccountNumber('12-34567')).toBe('**-*****');
    expect(maskAccountNumber('12345678')).toBe('****5678');
    expect(maskAccountNumber('0001-2345-6789')).toBe('****-****-6789');
  });
});
