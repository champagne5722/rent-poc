import { expect, it } from 'vitest';
import { SUBLEASE_TEMPLATE, bindTemplate } from './clause-library';
import { buildSubleaseNoticeClauses } from './sublease-clauses';
import type { SubleaseContractFields } from './types';
import golden from './sublease-clauses.golden.json';

// 轉租契約的條文和住宅租賃契約共用公告文字相同的段落（#1335）。共用之後，轉租契約印出的條文一個字都不能變（ADR-0005）：
// 這份基準是共用之前的輸出。

const FIELDS: SubleaseContractFields = {
  landlordName: '甲租賃住宅管理股份有限公司', landlordEmail: 'ops@example.com', tenantName: '李小姐', tenantEmail: 'lee@example.com',
  propertyName: '信義小宅', propertyAddress: '台北市信義區松仁路 1 號 5 樓', propertyType: '整層住家', propertySize: 25,
  equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  rent: 32000, deposit: 64000, startDate: '2027-02-01', endDate: '2027-12-31', payDay: 10, extra: '',
  masterLeaseStart: '2027-01-01', masterLeaseEnd: '2029-12-31',
  ...bindTemplate([], { template: SUBLEASE_TEMPLATE, library: [] }),
};
const CUSTOM: SubleaseContractFields = { ...FIELDS, extra: '承租人得養一隻貓。', terms: { electricityBilling: 'per_period', feePayers: { management: 'party_b' }, restoreOnReturn: 'as_is', earlyTermination: 'allowed', notarization: 'agreed', scope: 'part', scopeNote: '主臥', rentPaymentMethod: 'cash' } };

const BLANK: SubleaseContractFields = { ...FIELDS, rent: null, deposit: null, startDate: '', endDate: '', payDay: null, masterLeaseStart: undefined, masterLeaseEnd: undefined, equipmentAnnex: [] };

it('共用段落之後，轉租契約的條文和共用之前逐字相同', () => {
  expect(buildSubleaseNoticeClauses(FIELDS, '2027-01-20')).toEqual(golden.default);
  expect(buildSubleaseNoticeClauses(CUSTOM)).toEqual(golden.custom);
  expect(buildSubleaseNoticeClauses(BLANK)).toEqual(golden.blank);
});
