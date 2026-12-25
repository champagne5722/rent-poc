import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, DEFAULT_TEMPLATE, bindTemplate } from '../clause-library';
import { blockerAnchor } from '../contract-draft/spec';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '../lease-notice/annex-fixtures';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { LEASE_NOTICE_TERM_LABELS } from '../lease-notice/terms';
import { FILLED_LEASE_PAYMENT_TERMS } from '../lease-payment-terms/fixtures';
import { PAYMENT_TERM_LABELS } from '../lease-payment-terms/terms';
import type { Contract, LeaseContractFields } from '../types';
import { initialFieldsFor, missingFieldsForSendOf, missingFieldsOf } from './index';
import { noticeLimitIssues } from './lease-family';
import { initialLeaseFields } from './lease';

// 住宅租賃契約的送簽前檢查（#1335）：公告要雙方選的項目沒選時擋下，只有 v7 起檢查，v6 以下不檢查（ADR-0005）；
// 押金超過二個月租金、租期少於三十日時擋下，和包租、轉租用同一組檢查，不分範本版本。

const PROPERTY = { name: '信義小宅', address: '臺北市（示範）信義區測試路 1 號', type: '整層住家', size: 25, default_rent: 30000 } as never;

function lease(over: Partial<LeaseContractFields> = {}): Contract {
  const fields: LeaseContractFields = {
    ...(initialFieldsFor('lease', { property: PROPERTY }) as LeaseContractFields),
    landlordName: '王大明',
    landlordEmail: 'owner@example.com',
    tenantName: '李小姐',
    tenantEmail: 'lee@example.com',
    startDate: '2027-02-01',
    endDate: '2028-01-31',
    leaseTerms: FILLED_LEASE_NOTICE_TERMS,
    paymentTerms: FILLED_LEASE_PAYMENT_TERMS,
    // 附件一與附件三也填好（#1338），這裡只看雙方約定事項與押金、租期
    conditionAnnex: FILLED_LEASE_CONDITION_ANNEX,
    tenantRepairAnnex: FILLED_TENANT_REPAIR_ANNEX,
    // 新草稿目前綁 v6（template-registry 的 NEW_DRAFT_VERSION_CAP），這裡明確指定 v7
    ...bindTemplate([], { template: LEASE_TEMPLATE_V7 }),
    ...over,
  };
  return { id: '01HZ0000000000000000ABCDEF', status: 'draft', contract_type: 'lease', fields, signing_method: 'online', review_delivered_on: null, signature_fields: [] } as unknown as Contract;
}

const both = (c: Contract) => [missingFieldsForSendOf(c), missingFieldsOf(c)];

describe('住宅租賃契約 v7 的送簽前檢查', () => {
  it('新建的草稿仍綁 v6，v6 不檢查雙方約定事項（新的簽約頁串接前）', () => {
    const fresh = { contract_type: 'lease', fields: initialFieldsFor('lease', { property: PROPERTY }) } as unknown as Contract;
    expect((fresh.fields as LeaseContractFields).templateVersion).toBe(6);
    expect(missingFieldsOf(fresh)).not.toContain(LEASE_NOTICE_TERM_LABELS.notarization);
  });

  it('明確綁 v7 時，欄位與選擇都齊了就沒有缺漏', () => {
    expect((lease().fields as LeaseContractFields).templateVersion).toBe(7);
    for (const missing of both(lease())) expect(missing).toEqual([]);
  });

  it('公告要雙方選的項目沒選時，一項一項列出', () => {
    const L = LEASE_NOTICE_TERM_LABELS;
    for (const missing of both(lease({ leaseTerms: undefined }))) {
      expect(missing).toEqual([L.restoreOnReturn, L.earlyTermination, L.electronicNotice, L.notarization]);
    }
  });

  it('管理費由承租人負擔、第六條沒填金額：附件一第 11 項有月繳金額就不缺，沒有才缺（#1338 的接點）', () => {
    const P = PAYMENT_TERM_LABELS;
    const tenantPays = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b' as const };
    const annex = (extra: Record<string, string>, values: Record<string, string>) => ({
      ...FILLED_LEASE_CONDITION_ANNEX,
      choices: { ...FILLED_LEASE_CONDITION_ANNEX.choices, ...extra },
      values: { ...FILLED_LEASE_CONDITION_ANNEX.values, ...values },
    });
    for (const missing of both(lease({ paymentTerms: tenantPays }))) expect(missing).toEqual([P.managementFeeMonthly]);
    const carried = lease({ paymentTerms: tenantPays, conditionAnnex: annex({ committee: 'yes', managementFee: 'monthly', parking: 'no', arrears: 'no' }, { managementFeeMonthly: '1500' }) });
    for (const missing of both(carried)) expect(missing).toEqual([]);
  });

  it('租金支付、費用與稅費沒選時（#1336），排在租期與押金之後、雙方約定事項之前，照公告的點次', () => {
    const P = PAYMENT_TERM_LABELS;
    const L = LEASE_NOTICE_TERM_LABELS;
    const none = lease({ payDay: null, paymentTerms: undefined, leaseTerms: { ...FILLED_LEASE_NOTICE_TERMS, notarization: 'agreed', enforcement: 'not_agreed' }, deposit: 90000 });
    for (const missing of both(none)) {
      expect(missing).toEqual([
        '押金（最高不得超過二個月租金）',
        P.payDay,
        P.rentPayment,
        P.managementFee,
        P.waterFee,
        P.electricityFee,
        P.gasFee,
        P.internetFee,
        P.notarizationFee,
        P.notarizationFeePayer,
      ]);
      expect(missing).not.toContain(L.notarization);
    }
  });

  it('綁 v7 的新草稿不預填每月繳款日（沒選過的不印成約定）；綁 v6 的照舊預填 5 日', () => {
    const fresh = initialFieldsFor('lease', { property: PROPERTY }) as LeaseContractFields;
    expect(fresh.payDay).toBe(5);
    expect(initialLeaseFields({ property: PROPERTY }, LEASE_TEMPLATE_V7).payDay).toBeNull();
  });

  it('v6 的草稿不檢查租金支付、費用與稅費', () => {
    const v6 = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE }), paymentTerms: undefined, payDay: null });
    for (const missing of both(v6)) expect(missing).toEqual([]);
  });

  it('押金超過二個月租金、租期少於三十日時擋下，文字和包租、轉租相同', () => {
    const over = lease({ rent: 30000, deposit: 90000, startDate: '2027-02-01', endDate: '2027-02-20' });
    const expected = ['租期（不得少於三十日）', '押金（最高不得超過二個月租金）'];
    for (const missing of both(over)) expect(missing).toEqual(expected);
    const f = over.fields as LeaseContractFields;
    expect(noticeLimitIssues(f)).toEqual(expected);
    for (const type of ['master_lease', 'sublease'] as const) {
      const family = { contract_type: type, fields: { ...initialFieldsFor(type, { property: PROPERTY }), ...f } } as unknown as Contract;
      expect(missingFieldsOf(family)).toEqual(expect.arrayContaining(expected));
    }
  });

  it('押金與租期的缺漏連到草稿頁既有的押金與租期迄日欄位', () => {
    const over = lease({ rent: 30000, deposit: 90000, startDate: '2027-02-01', endDate: '2027-02-20' });
    expect(blockerAnchor(over, null, '押金（最高不得超過二個月租金）還沒填')).toBe('f-deposit');
    expect(blockerAnchor(over, null, '租期（不得少於三十日）還沒填')).toBe('f-endDate');
  });

  it('剛好二個月押金、三十日租期可以送簽', () => {
    for (const missing of both(lease({ rent: 30000, deposit: 60000, startDate: '2027-02-01', endDate: '2027-03-02' }))) expect(missing).toEqual([]);
  });

  it('v6 的草稿不檢查雙方約定事項；押金與租期的限制是法律規定，不分版本照樣擋下', () => {
    // 租賃住宅市場發展及管理條例第 7 條第 1 項：押金不得逾二個月之租金總額。租期少於三十日不適用該條例（第 4 條）
    const v6 = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE }), leaseTerms: undefined, deposit: 90000, rent: 30000, endDate: '2027-02-20' });
    for (const missing of both(v6)) expect(missing).toEqual(['租期（不得少於三十日）', '押金（最高不得超過二個月租金）']);
    const legal = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE }), leaseTerms: undefined, deposit: 60000, rent: 30000 });
    for (const missing of both(legal)) expect(missing).toEqual([]);
  });
});
