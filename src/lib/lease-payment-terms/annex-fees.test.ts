import { describe, expect, it } from 'vitest';
import type { ConditionAnnex } from '../master-lease-annex/types';
import type { LeasePaymentTerms } from '../types';
import { FILLED_LEASE_PAYMENT_TERMS } from './fixtures';
import { annexFeeAmounts, paymentTermsWithAnnexFees } from './annex-fees';

// 附件一第 11 項的管理費金額帶到第六條（#1338 留給 #1336 的接點，票 #1338「主控的判斷」附件一第 11 項那一列）。規則只在 annex-fees.ts。

const annex = (choices: Record<string, string>, values: Record<string, string>): ConditionAnnex => ({ version: 1, filledOn: '', choices, values });
const WITH_FEES = annex(
  { committee: 'yes', managementFee: 'monthly', parkingFee: 'monthly' },
  { managementFeeMonthly: '1,500', parkingFeeMonthly: '800' },
);
const TENANT_PAYS: LeasePaymentTerms = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b', managementFeeMonthly: undefined, parkingFeeMonthly: undefined };

describe('annexFeeAmounts：附件一第 11 項能帶的金額', () => {
  it('有管理委員會、兩列都選月繳：取兩個月繳金額，逗號與空白、「元」字拿掉', () => {
    expect(annexFeeAmounts(WITH_FEES)).toEqual({ managementFeeMonthly: 1500, parkingFeeMonthly: 800 });
    expect(annexFeeAmounts(annex({ committee: 'yes', managementFee: 'monthly' }, { managementFeeMonthly: ' 2000 元' }))).toEqual({ managementFeeMonthly: 2000 });
  });

  it('沒有管理委員會、沒選月繳、金額不是整數、沒有附件一：不帶', () => {
    expect(annexFeeAmounts(annex({ committee: 'no', managementFee: 'monthly' }, { managementFeeMonthly: '1500' }))).toEqual({});
    expect(annexFeeAmounts(annex({ committee: 'yes', managementFee: 'quarterly' }, { managementFeeQuarterly: '4500', managementFeeMonthly: '1500' }))).toEqual({});
    expect(annexFeeAmounts(annex({ committee: 'yes', managementFee: 'monthly' }, { managementFeeMonthly: '約一千五' }))).toEqual({});
    expect(annexFeeAmounts(annex({ committee: 'yes', managementFee: 'monthly' }, { managementFeeMonthly: '1500.5' }))).toEqual({});
    expect(annexFeeAmounts(annex({ committee: 'yes', managementFee: 'monthly' }, { managementFeeMonthly: '' }))).toEqual({});
    expect(annexFeeAmounts(undefined)).toEqual({});
  });
});

describe('沒有車位：費用條文不印停車位管理費', () => {
  const annexSaysNo = annex({ committee: 'yes', managementFee: 'monthly', parkingFee: 'monthly', parking: 'no' }, { managementFeeMonthly: '1,500', parkingFeeMonthly: '800' });

  it('附件一第 3 項選「無停車位」：不從附件一帶入停車位的金額，管理費照帶', () => {
    expect(annexFeeAmounts(annexSaysNo)).toEqual({ managementFeeMonthly: 1500 });
  });

  it('登記標示沒有車位：費用條文自己存的金額與附件一的金額都去掉，管理費不受影響', () => {
    expect(paymentTermsWithAnnexFees({ ...TENANT_PAYS, parkingFeeMonthly: 900 }, WITH_FEES, { hasParking: false })).toMatchObject({ managementFeeMonthly: 1500, parkingFeeMonthly: null });
    // 管理費不是由承租人負擔時也一樣
    expect(paymentTermsWithAnnexFees({ ...TENANT_PAYS, managementFee: 'party_a', parkingFeeMonthly: 900 }, undefined, { hasParking: false })?.parkingFeeMonthly).toBeNull();
  });

  it('登記標示有車位、還沒選或還沒有登記標示：照自己填的金額，不看附件一第 3 項（#1492）', () => {
    for (const premises of [{ hasParking: true }, {}, undefined]) {
      expect(paymentTermsWithAnnexFees({ ...TENANT_PAYS, parkingFeeMonthly: 900 }, annexSaysNo, premises)?.parkingFeeMonthly).toBe(900);
    }
  });
});

describe('paymentTermsWithAnnexFees：第六條沒自己填金額時，用附件一的', () => {
  it('費用由承租人負擔、第六條沒填：帶入附件一的兩個金額', () => {
    expect(paymentTermsWithAnnexFees(TENANT_PAYS, WITH_FEES, undefined)).toMatchObject({ managementFeeMonthly: 1500, parkingFeeMonthly: 800 });
  });

  it('業者在第六條填了金額就用業者填的，只補沒填的那一個', () => {
    expect(paymentTermsWithAnnexFees({ ...TENANT_PAYS, managementFeeMonthly: 1800 }, WITH_FEES, undefined)).toMatchObject({ managementFeeMonthly: 1800, parkingFeeMonthly: 800 });
    expect(paymentTermsWithAnnexFees({ ...TENANT_PAYS, managementFeeMonthly: 0, parkingFeeMonthly: null }, WITH_FEES, undefined)).toMatchObject({ managementFeeMonthly: 0, parkingFeeMonthly: 800 });
  });

  it('費用由出租人負擔、沒選、選其他：不帶', () => {
    for (const payer of ['party_a', 'other', undefined] as const) {
      const terms = { ...TENANT_PAYS, managementFee: payer };
      expect(paymentTermsWithAnnexFees(terms, WITH_FEES, undefined)).toEqual(terms);
    }
  });

  it('沒有第六條的資料時，費用負擔沒選，什麼都不帶，也不憑空生出資料', () => {
    expect(paymentTermsWithAnnexFees(undefined, WITH_FEES, undefined)).toBeUndefined();
  });

  it('不改傳進來的物件', () => {
    const before = JSON.stringify(TENANT_PAYS);
    paymentTermsWithAnnexFees(TENANT_PAYS, WITH_FEES, undefined);
    expect(JSON.stringify(TENANT_PAYS)).toBe(before);
  });
});
