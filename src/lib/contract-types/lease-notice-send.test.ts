import { describe, expect, it } from 'vitest';
import { LEASE_TEMPLATE_V7, DEFAULT_TEMPLATE, bindTemplate } from '../clause-library';
import { blockerAnchor } from '../contract-draft/spec';
import { FILLED_LEASE_CONDITION_ANNEX, FILLED_TENANT_REPAIR_ANNEX } from '../lease-notice/annex-fixtures';
import { buildLeaseNoticeClauses } from '../lease-notice/clauses';
import { FILLED_LEASE_NOTICE_TERMS } from '../lease-notice/fixtures';
import { FILLED_LEASE_PREMISES_FIELDS } from '../lease-notice/premises-fixtures';
import { PREMISES_TERM_LABELS } from '../lease-premises/terms';
import { PARTY_CONTACT_LABELS } from '../lease-party-contact/terms';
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
    // 租賃標的與當事人聯絡資料也填好（#1337）。權利範圍由伺服器端建立草稿時帶入
    ...FILLED_LEASE_PREMISES_FIELDS,
    rightsScope: { kind: 'whole' },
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

  it('停車位每月金額（#1492）：有沒有車位只看登記標示。有車位、管理費由承租人負擔而沒填金額時列缺漏，條文也照登記標示印', () => {
    const P = PAYMENT_TERM_LABELS;
    const tenantPays = { ...FILLED_LEASE_PAYMENT_TERMS, managementFee: 'party_b' as const, managementFeeMonthly: 1500 };
    const withParking = (hasParking: boolean): Partial<LeaseContractFields> => ({
      premises: {
        ...FILLED_LEASE_PREMISES_FIELDS.premises,
        hasParking,
        ...(hasParking ? { carSpaces: 1, motorcycleSpaces: 0, carParking: { level: 'below', floor: '2', kind: 'flat', spaceNo: '12' } } : {}),
      },
      premisesTerms: { ...FILLED_LEASE_PREMISES_FIELDS.premisesTerms, ...(hasParking ? { parkingUse: 'all_day' } : {}) },
    });
    const feeClause = (c: Contract) => buildLeaseNoticeClauses(c.fields as LeaseContractFields)[5].body;
    for (const missing of both(lease({ paymentTerms: tenantPays, ...withParking(true) }))) expect(missing).toEqual([P.parkingFeeMonthly]);
    // 填 0 算有填
    for (const missing of both(lease({ paymentTerms: { ...tenantPays, parkingFeeMonthly: 0 }, ...withParking(true) }))) expect(missing).toEqual([]);
    // 由出租人負擔時不必填
    for (const missing of both(lease({ ...withParking(true) }))) expect(missing).toEqual([]);
    // 登記標示沒有車位：不缺，留著的金額也不印
    const none = lease({ paymentTerms: { ...tenantPays, parkingFeeMonthly: 900 }, ...withParking(false) });
    for (const missing of both(none)) expect(missing).toEqual([]);
    expect(feeClause(none)).toContain('停車位每月＿＿＿元整');
    // 附件一第 3 項選「無停車位」不影響：登記標示有車位就照登記標示
    const annexSaysNo = { ...FILLED_LEASE_CONDITION_ANNEX, choices: { ...FILLED_LEASE_CONDITION_ANNEX.choices, parking: 'no' } };
    const kept = lease({ paymentTerms: { ...tenantPays, parkingFeeMonthly: 900 }, ...withParking(true), conditionAnnex: annexSaysNo });
    expect(feeClause(kept)).toContain('停車位每月900元整');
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

  it('公告的點次順序：租期與押金的限制、第二點租賃標的、第四六七點租金與費用、第十到二十一點雙方約定、第二十三點當事人，最後是附件（#1337）', () => {
    const P = PAYMENT_TERM_LABELS;
    const L = LEASE_NOTICE_TERM_LABELS;
    const T = PREMISES_TERM_LABELS;
    const C = PARTY_CONTACT_LABELS;
    const none = lease({
      deposit: 90000,
      payDay: null,
      paymentTerms: undefined,
      leaseTerms: undefined,
      propertyBuildingNo: undefined,
      premises: undefined,
      premisesTerms: undefined,
      partyA: undefined,
      partyB: undefined,
      conditionAnnex: undefined,
      tenantRepairAnnex: undefined,
    });
    for (const missing of both(none)) {
      const at = (label: string) => missing.indexOf(label);
      const order = [
        '押金（最高不得超過二個月租金）',
        '基地坐落：段',
        T.buildingNo,
        T.seizure,
        T.scope,
        P.payDay,
        P.managementFee,
        L.restoreOnReturn,
        L.notarization,
        C.lessee.registeredAddress.person,
        C.lessor.phone,
      ].map(at);
      expect(order.every((i) => i >= 0), JSON.stringify(missing)).toBe(true);
      expect(order, JSON.stringify(missing)).toEqual([...order].sort((a, b) => a - b));
      // 附件一與附件三的缺漏（#1338）接在第二十三點之後
      expect(missing.slice(missing.indexOf(C.lessor.phone) + 1).length).toBeGreaterThan(0);
    }
  });

  it('租賃標的與當事人資料沒填：一項一項列出（#1337）；v6 不檢查', () => {
    const T = PREMISES_TERM_LABELS;
    const C = PARTY_CONTACT_LABELS;
    const bare = lease({ ...FILLED_LEASE_PREMISES_FIELDS, premisesTerms: {}, partyA: undefined, partyB: undefined, propertyBuildingNo: undefined });
    for (const missing of both(bare)) expect(missing).toEqual([T.buildingNo, T.encumbrance, T.seizure, T.scope, C.lessee.registeredAddress.person, C.lessee.mailingAddress, C.lessee.phone, C.lessor.registeredAddress.person, C.lessor.mailingAddress, C.lessor.phone]);
    const v6 = lease({ ...bindTemplate([], { template: DEFAULT_TEMPLATE }), premises: undefined, premisesTerms: undefined, partyA: undefined, partyB: undefined, propertyBuildingNo: undefined, leaseTerms: undefined, paymentTerms: undefined, rightsScope: undefined });
    for (const missing of both(v6)) expect(missing).toEqual([]);
  });

  it('附件三的修繕聯絡方式選「同本契約第二十三條出租人基本資料」：出租人電話沒填列為缺漏，填了之後第二十三條印得出電話（#1338、#1337）', () => {
    const C = PARTY_CONTACT_LABELS;
    expect(FILLED_TENANT_REPAIR_ANNEX.contact).toBe('lessor_basic');
    const { phone: _phone, ...withoutPhone } = FILLED_LEASE_PREMISES_FIELDS.partyA!; // eslint-disable-line @typescript-eslint/no-unused-vars
    for (const missing of both(lease({ partyA: withoutPhone }))) expect(missing).toEqual([C.lessor.phone]);
    const ready = lease();
    for (const missing of both(ready)) expect(missing).toEqual([]);
    const body = buildLeaseNoticeClauses(ready.fields as LeaseContractFields)[22].body;
    expect(body).toContain(`（二）出租人之姓名：王大明、戶籍地址：${FILLED_LEASE_PREMISES_FIELDS.partyA!.registeredAddress}、通訊地址：${FILLED_LEASE_PREMISES_FIELDS.partyA!.mailingAddress}、聯絡電話：${FILLED_LEASE_PREMISES_FIELDS.partyA!.phone}。`);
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

  it('押金空白列為缺漏，填 0 算有填；租金空白、0、負數都列為缺漏（#1492）', () => {
    for (const missing of both(lease({ deposit: null }))) expect(missing).toEqual(['押金']);
    for (const missing of both(lease({ deposit: 0 }))) expect(missing).toEqual([]);
    expect(both(lease({ rent: null }))).toEqual([['租金'], ['月租金']]);
    for (const rent of [0, -1]) for (const missing of both(lease({ rent, deposit: 0 }))) expect(missing).toEqual(expect.arrayContaining(['月租金（必須大於 0）']));
    expect(blockerAnchor(lease({ rent: 0 }), null, '月租金（必須大於 0）還沒填')).toBe('f-rent');
    expect(blockerAnchor(lease({ deposit: null }), null, '押金還沒填')).toBe('f-deposit');
  });

  it('升版不檢查 v6 存著的舊值，所以送簽前要擋：租金與押金不是整數、押金是空字串或負數（#1492）', () => {
    const missingOf = (over: object) => both(lease(over as Partial<LeaseContractFields>));
    for (const missing of missingOf({ rent: 21000.5, deposit: 0 })) expect(missing).toContain('月租金（必須是整數）');
    for (const missing of missingOf({ rent: 21000, deposit: '' })) expect(missing).toContain('押金');
    for (const deposit of [-1, 100.5, '42000']) for (const missing of missingOf({ rent: 21000, deposit })) expect(missing).toContain('押金（必須是 0 以上的整數）');
    expect(blockerAnchor(lease({ rent: 21000.5 }), null, '月租金（必須是整數）還沒填')).toBe('f-rent');
    expect(blockerAnchor(lease({ deposit: -1 }), null, '押金（必須是 0 以上的整數）還沒填')).toBe('f-deposit');
  });

  it('v6 的草稿照舊：押金空白、租金是 0 都不列缺漏（#1492）', () => {
    const v6 = { ...bindTemplate([], { template: DEFAULT_TEMPLATE }), leaseTerms: undefined };
    for (const missing of both(lease({ ...v6, deposit: null }))) expect(missing).toEqual([]);
    for (const missing of both(lease({ ...v6, rent: 0, deposit: 0 }))) expect(missing).toEqual([]);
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
