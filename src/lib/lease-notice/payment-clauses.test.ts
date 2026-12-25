import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, bindTemplate } from '../clause-library';
import { FAKE_ACCOUNT, FILLED_LEASE_PAYMENT_TERMS } from '../lease-payment-terms/fixtures';
import { maskAccountNumber } from '../lease-payment-terms/terms';
import type { LeaseContractFields, LeasePaymentTerms } from '../types';
import { buildLeaseNoticeClauses } from './clauses';
import { FILLED_LEASE_NOTICE_TERMS } from './fixtures';

// 住宅租賃契約 v7 的第四、六、七條（#1336）：選了的勾實心方塊並填值，沒選的照公告印空白，不印成約定。

const FIELDS: LeaseContractFields = {
  landlordName: '王大明',
  landlordEmail: 'owner@example.com',
  tenantName: '李小姐',
  tenantEmail: 'lee@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市（示範）信義區測試路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  equipmentAnnex: [],
  rent: 32000,
  deposit: 64000,
  startDate: '2027-02-01',
  endDate: '2028-01-31',
  payDay: 10,
  extra: '',
  leaseTerms: FILLED_LEASE_NOTICE_TERMS,
  ...bindTemplate([], { template: LEASE_TEMPLATE_V7, library: [] }),
};

const body = (point: number, paymentTerms: LeasePaymentTerms | undefined, extra: Partial<LeaseContractFields> = {}) =>
  buildLeaseNoticeClauses({ ...FIELDS, ...extra, paymentTerms })[point - 1].body;

describe('第四條　租金約定及支付', () => {
  it('只做月繳：印每期繳一個月租金，勾每月的付款日，每期那一格不勾', () => {
    expect(body(4, undefined)).toContain('承租人每月租金為新臺幣（下同）32,000元整，每期應繳納1個月租金，並於■每月10日□每期＿＿＿前支付');
    expect(body(4, undefined)).toContain('出租人於租賃期間亦不得藉任何理由要求調漲租金。');
  });

  it('繳款日不是 1 到 31 的整數：每月的框不勾，日期印空格，不印成已約定', () => {
    for (const bad of ['', 0, 45, 1.5]) {
      expect(body(4, undefined, { payDay: bad as unknown as number })).toContain('並於□每月＿＿＿日□每期＿＿＿前支付');
    }
  });

  it('沒選支付方式：三個框都不勾，金融機構、戶名、帳號都是底線', () => {
    expect(body(4, undefined)).toContain('租金支付方式：□現金繳付□轉帳繳付：金融機構：＿＿＿，戶名：＿＿＿，帳號：＿＿＿。□其他：＿＿＿。');
  });

  it('現金：只勾現金', () => {
    expect(body(4, FILLED_LEASE_PAYMENT_TERMS)).toContain('租金支付方式：■現金繳付□轉帳繳付：金融機構：＿＿＿，戶名：＿＿＿，帳號：＿＿＿。□其他：＿＿＿。');
  });

  it('轉帳：印完整的帳號；讀不到完整帳號的人拿到的欄位只有遮罩，印遮罩', () => {
    const transfer: LeasePaymentTerms = { rentPayment: 'transfer', transferBank: '測試銀行信義分行', transferAccountName: '王大明', transferAccount: FAKE_ACCOUNT, transferAccountMasked: maskAccountNumber(FAKE_ACCOUNT) };
    expect(body(4, transfer)).toContain(`□現金繳付■轉帳繳付：金融機構：測試銀行信義分行，戶名：王大明，帳號：${FAKE_ACCOUNT}。□其他：＿＿＿。`);
    const masked: LeasePaymentTerms = { ...transfer, transferAccount: undefined };
    expect(body(4, masked)).toContain('帳號：****-****-6789。');
  });

  it('其他：印說明；改選現金後不印留著的轉帳資料', () => {
    expect(body(4, { rentPayment: 'other', rentPaymentOtherNote: '每月以支票支付' })).toContain('□現金繳付□轉帳繳付：金融機構：＿＿＿，戶名：＿＿＿，帳號：＿＿＿。■其他：每月以支票支付。');
    expect(body(4, { rentPayment: 'cash', transferBank: '測試銀行', transferAccountMasked: '****5678' })).not.toContain('測試銀行');
  });
});

describe('第六條　租賃期間相關費用之約定', () => {
  it('沒選：每一項都不勾，金額是底線，其他費用印「無」', () => {
    const text = body(6, undefined);
    expect(text).not.toContain('■');
    expect(text).toContain('租賃住宅每月＿＿＿元整。');
    expect(text).toContain('（六）其他費用及其支付方式：無。');
  });

  it('管理費由承租人負擔：勾承租人並印兩個金額；由出租人負擔時不印金額', () => {
    const tenant = body(6, { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b', managementFeeMonthly: 1500, parkingFeeMonthly: 800 });
    expect(tenant).toContain('（一）管理費：\n□由出租人負擔。\n■由承租人負擔。\n租賃住宅每月1,500元整。\n停車位每月800元整。');
    expect(tenant).toContain('承租人就增加部分之金額，以負擔百分之十為限');
    const landlord = body(6, { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_a', managementFeeMonthly: 1500 });
    expect(landlord).toContain('■由出租人負擔。\n□由承租人負擔。\n租賃住宅每月＿＿＿元整。');
  });

  it('附件一第 11 項填了月繳金額：管理費由承租人負擔時帶到第六條，業者填的優先（#1338 的接點）', () => {
    const conditionAnnex = { version: 1, filledOn: '', choices: { committee: 'yes', managementFee: 'monthly', parkingFee: 'monthly' }, values: { managementFeeMonthly: '1500', parkingFeeMonthly: '800' } };
    const terms: LeasePaymentTerms = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b' };
    const text = (t: LeasePaymentTerms) => body(6, t, { conditionAnnex });
    expect(text(terms)).toContain('租賃住宅每月1,500元整。\n停車位每月800元整。');
    expect(text({ ...terms, managementFeeMonthly: 1800 })).toContain('租賃住宅每月1,800元整。\n停車位每月800元整。');
    expect(text({ ...terms, managementFee: 'party_a' })).toContain('租賃住宅每月＿＿＿元整。');
  });

  it('水、瓦斯、網路：勾選負擔人，選其他時印說明', () => {
    const text = body(6, { ...FILLED_LEASE_PAYMENT_TERMS, waterFee: 'party_a', gasFee: 'other', gasFeeOtherNote: '依帳單平均分攤', internetFee: 'party_b' });
    expect(text).toContain('（二）水費：\n■由出租人負擔。\n□由承租人負擔。\n□其他：＿＿＿。');
    expect(text).toContain('（四）瓦斯費：\n□由出租人負擔。\n□由承租人負擔。\n■其他：依帳單平均分攤。');
    expect(text).toContain('（五）網路費：\n□由出租人負擔。\n■由承租人負擔。\n□其他：＿＿＿。');
  });

  it('電費由承租人負擔：勾選的計費方式，上限照公告印；由出租人負擔時兩種計費方式都不勾', () => {
    const perKwh = body(6, FILLED_LEASE_PAYMENT_TERMS);
    expect(perKwh).toContain('（三）電費：\n□由出租人負擔。\n■由承租人負擔。\n■以用電度數計費者，每度電費不得超過該租賃標的電費單「當期每度平均電價」');
    expect(perKwh).toContain('□非以用電度數計費者，出租人所收取之每期電費總金額，不得超過該租賃標的電費單之每期電費總額。');
    const landlord = body(6, { ...FILLED_LEASE_PAYMENT_TERMS, electricityFee: 'party_a', electricityBilling: 'per_period' });
    expect(landlord).toContain('■由出租人負擔。\n□由承租人負擔。\n□以用電度數計費者');
    expect(landlord).toContain('□非以用電度數計費者');
  });

  it('其他費用有填時印填的內容', () => {
    expect(body(6, { ...FILLED_LEASE_PAYMENT_TERMS, otherFeesNote: '清潔費每月 300 元，隨租金支付' })).toContain('（六）其他費用及其支付方式：清潔費每月 300 元，隨租金支付。');
  });
});

describe('第七條　稅費負擔之約定', () => {
  it('房屋稅、地價稅固定由出租人負擔，沒有選項；其他稅費沒填印「無」', () => {
    const text = body(7, undefined);
    expect(text).toContain('（一）租賃住宅之房屋稅、地價稅由出租人負擔。');
    expect(text).toContain('（三）其他稅費及其支付方式：無。');
    expect(text).not.toContain('■');
  });

  it('同意辦理公證時印公證費與負擔方式；不辦理時留著的值不印', () => {
    const terms = { ...FILLED_LEASE_PAYMENT_TERMS, notarizationFee: 3000, notarizationFeePayer: 'split' as const, otherTaxesNote: '印花稅由出租人負擔' };
    const agreed = body(7, terms, { leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'agreed', enforcement: 'not_agreed' } });
    expect(agreed).toContain('（二）本契約租賃雙方同意辦理公證者，其公證費3,000元整。\n□由出租人負擔。\n□由承租人負擔。\n■由租賃雙方平均負擔。\n□其他：＿＿＿。');
    expect(agreed).toContain('（三）其他稅費及其支付方式：印花稅由出租人負擔。');
    const notAgreed = body(7, terms);
    expect(notAgreed).toContain('其公證費＿＿＿元整。\n□由出租人負擔。\n□由承租人負擔。\n□由租賃雙方平均負擔。');
  });
});

describe('第十一條第四項　電費資訊', () => {
  it('照公告印：條件就寫在條文裡，引用第六條', () => {
    expect(body(11, FILLED_LEASE_PAYMENT_TERMS)).toContain('依第六條規定約定電費由承租人負擔者，出租人應提供承租人租賃標的之電費資訊。承租人亦得逕向台灣電力股份有限公司申辦查詢租賃期間之有關電費資訊。');
  });
});
