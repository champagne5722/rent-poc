// 轉租契約書 PDF 測試的欄位（#1318）。只給測試引用（檔名 .fixture.ts）。示範值，不含真實個資。

import type { SubleaseContractFields } from './types';

/** 範本 v3 的轉租合約：附平台自訂的現況確認附件。v4 的對照組。 */
export const SUBLEASE_FIELDS_V3: SubleaseContractFields = {
  landlordName: '安居包租股份有限公司',
  landlordEmail: 'ops@example.com',
  tenantName: '李小華',
  tenantEmail: 'tenant@example.com',
  propertyName: '信義小宅',
  propertyAddress: '臺北市信義區松仁路 1 號 5 樓',
  propertyType: '整層住家',
  propertySize: 25,
  rent: 26000,
  deposit: 52000,
  startDate: '2027-02-01',
  endDate: '2027-12-31',
  payDay: 5,
  extra: '',
  equipmentAnnex: [{ movableId: '01MVB0000000000000BHVEJFKE', provider: 'host', name: '冷氣', quantity: 2, repair: 'landlord', note: '' }],
  routing: { caseKind: 'sublease', brokerMediated: false },
  terms: { partyB: { mailingAddress: '臺北市（示範）中正區測試路 1 號' } },
  masterLeaseStart: '2027-01-01',
  masterLeaseEnd: '2029-12-31',
  templateId: 'sublease-agreement',
  templateVersion: 3,
  clauses: [],
};
